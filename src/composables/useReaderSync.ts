/**
 * @file useReaderSync.ts
 * @description 阅读器进度持久化、跨标签页 SSE 广播与漫画排版首选项记忆。
 *
 * 遵循 docs/agents/frontend.md 规范：
 * - 纯领域逻辑组合式函数；
 * - 处理进度去抖同步、组件卸载回写与用户偏好联动。
 */

import { onBeforeUnmount, watch, type Ref } from 'vue'
import { useDebounceFn, useEventListener } from '@vueuse/core'
import { onAuthSuccess, onSessionReset } from '@/api/client'
import { useSystemEvents } from '@/composables/useSystemEvents'
import { normalizeSessionIdentity, useAuth } from '@/composables/useAuth'
import { useLibraryStore } from '@/stores/library'
import { useReadingSession } from '@/composables/useReadingSession'
import type { ComicDetail } from '@/types'

const READ_PROGRESS_BROADCAST_DEBOUNCE_MS = 800
const SESSION_RECORD_DEBOUNCE_MS = 500

export interface UseReaderSyncOptions {
  /** 漫画渠道标识 */
  source: Ref<string>
  /** 漫画车号 ID */
  sourceId: Ref<string>
  /** 漫画完整详情数据引用 */
  detail: Ref<ComicDetail | null>
  /** 当前阅读的页码 */
  currentPage: Ref<number>
  /** 上次阅读记录引用 */
  lastRead: Ref<number>
  /** 清理激活漫画特定配置回调 */
  clearActiveComic: () => void
  /** 应用当前漫画的排版与翻页方向偏好 */
  applyComicPreferences: (source: string, sourceId: string, tags?: string[]) => void
  /** 前后画页按需预加载回调 */
  preloadAround: (page: number) => void
  /** 冷启动会话跨端进度对齐期间暂挂同步写回，防旧页码踩踏服务端更新进度 */
  suspendSync?: Ref<boolean>
}

export function useReaderSync(options: UseReaderSyncOptions) {
  const {
    source,
    sourceId,
    detail,
    currentPage,
    lastRead,
    clearActiveComic,
    applyComicPreferences,
    preloadAround,
    suspendSync,
  } = options

  const libraryStore = useLibraryStore()
  const { broadcastLocalChange } = useSystemEvents()
  const { userId, authenticated, role } = useAuth()
  const initialIdentity = normalizeSessionIdentity(authenticated.value, role.value, userId.value)
  const { recordSession, deactivateSession: rawDeactivateSession } = useReadingSession()

  let pendingProgress: { source: string; sourceId: string; page: number } | null = null
  let pendingSession: {
    source: string
    sourceId: string
    page: number
    totalPages: number
  } | null = null
  let lastSessionComicKey = ''
  let sessionDeactivated = false
  let sessionReset = false

  function flushReadingProgressSync() {
    if (sessionReset || suspendSync?.value || !pendingProgress) return
    const target = pendingProgress
    pendingProgress = null
    if (target.page > 0 && target.source && target.sourceId) {
      libraryStore.setReadingProgressLocal(
        target.source,
        target.sourceId,
        target.page,
        userId.value,
      )
      broadcastLocalChange({
        action: 'reading_progress_changed',
        source: target.source,
        source_id: target.sourceId,
        last_page: target.page,
        timestamp: Date.now(),
      })
    }
  }

  function flushSessionSync() {
    if (sessionReset || sessionDeactivated || suspendSync?.value || !pendingSession) return
    const target = pendingSession
    pendingSession = null
    recordSession(target)
  }

  const debouncedSyncReadingProgress = useDebounceFn(
    flushReadingProgressSync,
    READ_PROGRESS_BROADCAST_DEBOUNCE_MS,
  )

  const debouncedSyncSession = useDebounceFn(flushSessionSync, SESSION_RECORD_DEBOUNCE_MS)

  function deactivateSession() {
    sessionDeactivated = true
    pendingSession = null
    debouncedSyncSession.cancel?.()
    if (sessionReset) return
    rawDeactivateSession()
  }

  // 登出、401 或同标签页身份切换时立刻作废待写缓冲，防止随后 ReaderView 卸载把旧用户进度/隐藏作品写进新身份存储
  const stopSessionReset = onSessionReset(() => {
    sessionReset = true
    pendingProgress = null
    pendingSession = null
    debouncedSyncReadingProgress.cancel?.()
    debouncedSyncSession.cancel?.()
  })

  // 瞬态 401 静默续登为同一身份（ReaderView 保持挂载未重建）时恢复进度/会话同步；切换为异身份仍保持禁用直至卸载
  const stopAuthSuccess = onAuthSuccess(() => {
    if (
      authenticated.value &&
      normalizeSessionIdentity(authenticated.value, role.value, userId.value) === initialIdentity
    ) {
      sessionReset = false
    }
  })

  watch([source, sourceId], ([newSource, newSourceId], [oldSource, oldSourceId]) => {
    flushReadingProgressSync()
    if (newSource !== oldSource || newSourceId !== oldSourceId) {
      debouncedSyncSession.cancel?.()
      flushSessionSync()
      if (!sessionReset && !sessionDeactivated) {
        rawDeactivateSession()
      }
      sessionDeactivated = false
      lastSessionComicKey = ''
    }
    clearActiveComic()
  })

  watch(
    [currentPage, () => Boolean(suspendSync?.value)],
    ([page, suspended]) => {
      if (sessionReset || suspended) return
      lastRead.value = page
      if (page > 0 && source.value && sourceId.value) {
        if (
          pendingProgress &&
          (pendingProgress.source !== source.value || pendingProgress.sourceId !== sourceId.value)
        ) {
          flushReadingProgressSync()
        }
        pendingProgress = { source: source.value, sourceId: sourceId.value, page }
        void debouncedSyncReadingProgress()
      }
      preloadAround(page)
    },
    { immediate: true },
  )

  watch(
    [
      source,
      sourceId,
      currentPage,
      () => detail.value?.meta.page_count,
      () => Boolean(suspendSync?.value),
    ],
    ([s, sid, p, fullPages, suspended]) => {
      if (!s || !sid || p <= 0 || sessionDeactivated || sessionReset || suspended) return
      const comicKey = `${s}/${sid}`
      pendingSession = {
        source: s,
        sourceId: sid,
        page: p,
        totalPages: fullPages ?? 0,
      }
      if (comicKey !== lastSessionComicKey) {
        lastSessionComicKey = comicKey
        flushSessionSync()
      } else {
        void debouncedSyncSession()
      }
    },
    { immediate: true },
  )

  watch(
    () => detail.value,
    (d) => {
      if (d && source.value && sourceId.value) {
        applyComicPreferences(source.value, sourceId.value, d.meta.tags)
      }
    },
    { immediate: true },
  )

  const flushAllOnHide = () => {
    flushReadingProgressSync()
    flushSessionSync()
  }

  if (typeof window !== 'undefined') {
    useEventListener(window, 'pagehide', flushAllOnHide)
  }
  if (typeof document !== 'undefined') {
    useEventListener(document, 'visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushAllOnHide()
      }
    })
  }

  onBeforeUnmount(() => {
    stopSessionReset()
    stopAuthSuccess()
    debouncedSyncReadingProgress.cancel?.()
    debouncedSyncSession.cancel?.()
    clearActiveComic()
    if (sessionReset || suspendSync?.value) return
    lastRead.value = currentPage.value
    if (currentPage.value > 0 && source.value && sourceId.value) {
      pendingProgress = {
        source: source.value,
        sourceId: sourceId.value,
        page: currentPage.value,
      }
    }
    flushReadingProgressSync()
    flushSessionSync()
  })

  return {
    deactivateSession,
  }
}
