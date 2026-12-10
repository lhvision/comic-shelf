/**
 * @file useOfflineSync.ts
 * @description 客户端网络状态感知与离线事务自愈回写管道。
 *
 * 核心契约：
 * 1. 基于 VueUse useNetwork 感知浏览器在线/离线状态；
 * 2. 在网络重获连接（offline -> online）或页面前台唤醒时，静默消费 offline_actions 队列；
 * 3. 将离线产生的阅读进度与喜欢变动回写至后端 SQLite；
 * 4. 同步完成后静默触发 Pinia 书架 Store SWR 对齐最新元数据；
 * 5. 采用单例 Global State，保证全应用生命周期统一调度。
 */

import { ref, watch } from 'vue'
import { createGlobalState, tryOnMounted, useDocumentVisibility, useNetwork } from '@vueuse/core'
import { api, ApiError, onAuthSuccess, onSessionReset } from '@/api/client'
import {
  enqueueOfflineAction,
  getOfflineActions,
  removeOfflineAction,
  removeOfflineActions,
  type OfflineActionRecord,
  type OfflineActionType,
} from '@/utils/offlineDb'
import { useLibraryStore } from '@/stores/library'
import { normalizeStorageUserKey, useAuth } from '@/composables/useAuth'

export const useOfflineSync = createGlobalState(() => {
  const { isOnline } = useNetwork()
  const visibility = useDocumentVisibility()
  const { userId, authRequired, authenticated, isDirectPass, checking } = useAuth()
  const isSyncing = ref(false)
  const lastSyncTime = ref<number | null>(null)
  let rescanRequested = false

  const getNormalizedUid = () => normalizeStorageUserKey(userId.value)

  onSessionReset(() => {
    lastSyncTime.value = null
    rescanRequested = false
  })

  // 瞬时 401 静默续登或重新登录后自动补发被保留的离线队列
  onAuthSuccess(() => {
    if (isOnline.value) {
      void flushPendingActions()
    }
  })

  /**
   * 记录离线操作事务至 IndexedDB 队列
   *
   * @returns 是否成功落盘至离线队列（未认证或 IndexedDB 不可用/写入失败时返回 false）
   */
  async function recordOfflineAction(
    type: OfflineActionType,
    payload: Record<string, unknown>,
  ): Promise<boolean> {
    if (authRequired.value && !authenticated.value) return false
    const id = await enqueueOfflineAction({
      type,
      payload,
      userId: getNormalizedUid(),
    })
    if (id === null) return false
    if (isOnline.value) {
      void flushPendingActions()
    }
    return true
  }

  /**
   * 静默消费回写所有待处理的离线操作
   */
  async function flushPendingActions(): Promise<void> {
    if (!isOnline.value) return
    if (authRequired.value && !authenticated.value) return
    if (isSyncing.value) {
      rescanRequested = true
      return
    }
    isSyncing.value = true
    rescanRequested = false
    let abortedByTransientError = false
    let shouldRescan = false

    try {
      const currentUid = getNormalizedUid()
      const isSessionActive = () =>
        !(authRequired.value && !authenticated.value) && getNormalizedUid() === currentUid

      const actions = await getOfflineActions()
      if (!isSessionActive()) return
      if (actions.length === 0) {
        lastSyncTime.value = Date.now()
        return
      }

      // 合并同一用户对同一漫画的重复幂等动作（如离线连翻 50 页仅发送最后一次进度请求）
      const coalesced: Array<{
        latest: Required<OfflineActionRecord>
        ids: number[]
      }> = []
      const keyToGroup = new Map<string, { latest: Required<OfflineActionRecord>; ids: number[] }>()

      for (const item of actions) {
        // 安全护栏（fail-closed）：仅回写归属明确且与当前身份严格一致的记录，空/缺失 userId 绝不跨会话回放
        const owner = typeof item.userId === 'string' ? item.userId.trim() : ''
        if (!owner || owner !== currentUid) {
          continue
        }
        const source = typeof item.payload?.source === 'string' ? item.payload.source : ''
        const sourceId = typeof item.payload?.sourceId === 'string' ? item.payload.sourceId : ''
        if (source && sourceId && (item.type === 'reading_progress' || item.type === 'favorite')) {
          const dedupKey = `${item.type}:${source}:${sourceId}`
          const existing = keyToGroup.get(dedupKey)
          if (existing) {
            existing.latest = item
            existing.ids.push(item.id)
          } else {
            const group = { latest: item, ids: [item.id] }
            keyToGroup.set(dedupKey, group)
            coalesced.push(group)
          }
        } else {
          coalesced.push({ latest: item, ids: [item.id] })
        }
      }

      const removeIds = async (ids: number[]) => {
        if (ids.length === 1) {
          await removeOfflineAction(ids[0]!)
        } else if (ids.length > 1) {
          await removeOfflineActions(ids)
        }
      }

      for (const group of coalesced) {
        if (!isOnline.value || !isSessionActive()) break
        const item = group.latest
        try {
          if (item.type === 'reading_progress') {
            const { source, sourceId, page, total_pages } = item.payload as {
              source: string
              sourceId: string
              page: number
              total_pages?: number
            }
            if (source && sourceId && typeof page === 'number') {
              await api.saveReadingProgress(source, sourceId, page, total_pages)
            }
          } else if (item.type === 'favorite') {
            const { source, sourceId, favorite } = item.payload as {
              source: string
              sourceId: string
              favorite: boolean
            }
            if (source && sourceId && typeof favorite === 'boolean') {
              await api.setFavorite(source, sourceId, favorite)
            }
          }
          await removeIds(group.ids)
        } catch (error) {
          // 401 表示会话凭证暂时失效：保留离线队列并中止本轮回写，避免重连时永久丢数据
          if (error instanceof ApiError && error.status === 401) {
            abortedByTransientError = true
            break
          }
          // 若为其他客户端不可重试错误（如 400 非法参数、404 漫画已从服务端删除、403 权限不足），
          // 剔除该问题记录以防止离线队列死锁；仅在网络中断、401/408/429 或服务端 5xx 时中断留待重试
          if (
            error instanceof ApiError &&
            error.status >= 400 &&
            error.status < 500 &&
            error.status !== 408 &&
            error.status !== 429
          ) {
            await removeIds(group.ids)
            continue
          }
          abortedByTransientError = true
          break
        }
      }

      if (isSessionActive()) {
        lastSyncTime.value = Date.now()
      }
    } finally {
      isSyncing.value = false
      shouldRescan = rescanRequested && !abortedByTransientError
      rescanRequested = false
    }

    if (shouldRescan && isOnline.value && !(authRequired.value && !authenticated.value)) {
      await flushPendingActions()
    }
  }

  // 监听网络连接自愈：网络由离线变为在线时自动回写并静默刷新书架
  watch(isOnline, (online, wasOnline) => {
    if (online && wasOnline === false) {
      void (async () => {
        if (authRequired.value && !authenticated.value) return
        await flushPendingActions()
        if (isDirectPass.value || (authRequired.value && !authenticated.value)) return
        const libraryStore = useLibraryStore()
        await libraryStore.load(true)
      })()
    }
  })

  // 前台唤醒自愈：从后台切回可见状态时补发未同步队列（如之前因瞬态网络抖动中断）
  watch(visibility, (state, prev) => {
    if (state === 'visible' && prev === 'hidden' && isOnline.value) {
      void flushPendingActions()
    }
  })

  // 冷启动鉴权探测落定后自动补发重启前积压的离线队列
  watch(checking, (isChecking, wasChecking) => {
    if (!isChecking && wasChecking && isOnline.value) {
      void flushPendingActions()
    }
  })

  tryOnMounted(() => {
    queueMicrotask(() => {
      if (!checking.value && isOnline.value) {
        void flushPendingActions()
      }
    })
  })

  return {
    isOnline,
    isSyncing,
    lastSyncTime,
    recordOfflineAction,
    flushPendingActions,
  }
})
