import { computed, onWatcherCleanup, watch } from 'vue'
import { tryOnScopeDispose, useDebounceFn, useEventListener, useLocalStorage } from '@vueuse/core'
import type { MaybeRefOrGetter } from 'vue'
import { toValue } from 'vue'
import { api, ApiError, onSessionReset } from '@/api/client'
import { normalizeStorageUserKey, useAuth } from '@/composables/useAuth'
import { useOfflineSync } from '@/composables/useOfflineSync'

const LAST_READ_SAVE_DEBOUNCE_MS = 800

/**
 * 「上次读到哪里」的持久化与多端同步。
 *
 * 结合本地 LocalStorage 瞬时读写响应与后端 SQLite 用户隔离存储；
 * 采用 userId 命名空间隔离本地存储键，并在切换用户/漫画时向服务端拉取强对齐，
 * 翻页更新时以 800ms 防抖静默上报服务端，杜绝跨用户进度泄漏与污染。
 */

/** 单个作品待防抖上报的阅读进度快照 */
interface PendingProgressReport {
  source: string
  sourceId: string
  page: number
  epoch: number
  uid: string
}

export interface UseLastReadOptions {
  /** 冷启动并发对齐已接管首屏进度查询时跳过首次远端拉取，消除重复请求与 LWW 竞态 */
  skipInitialFetch?: boolean
}

export function useLastRead(
  source: MaybeRefOrGetter<string>,
  sourceId: MaybeRefOrGetter<string>,
  options: UseLastReadOptions = {},
) {
  const { userId, authRequired, authenticated, isDirectPass } = useAuth()
  const { recordOfflineAction } = useOfflineSync()
  const s = computed(() => toValue(source))
  const sid = computed(() => toValue(sourceId))
  const uid = computed(() => normalizeStorageUserKey(userId.value))
  const key = computed(() => `comic-shelf:last-read:${uid.value}:${s.value}/${sid.value}`)
  const storage = useLocalStorage<number>(key, 0, { writeDefaults: false, flush: 'sync' })
  const timeKey = computed(() => `${key.value}:ts`)
  const lastUpdated = useLocalStorage<number>(timeKey, 0, { writeDefaults: false, flush: 'sync' })
  let sessionEpoch = 0
  const pendingReports = new Map<string, PendingProgressReport>()
  let activeProgressFetch: AbortController | null = null
  let shouldSkipInitialFetch = Boolean(options.skipInitialFetch)

  // 单本直达沙箱（direct:）为服务端只读凭证，阅读进度仅保存在浏览器本地存储，不发起服务端读写或离线入队
  const canSyncWithServer = (targetUid = uid.value) =>
    !(authRequired.value && !authenticated.value) &&
    !isDirectPass.value &&
    !targetUid.startsWith('direct:')

  const isSessionValid = (capturedEpoch: number, capturedUid: string) =>
    capturedEpoch === sessionEpoch && uid.value === capturedUid && canSyncWithServer(capturedUid)

  // 2. 翻页时 800ms 防抖上报到后端用户进度表，网络异常时落盘至离线事务队列；
  //    待上报项按作品聚合到 Map，同一防抖窗口内快速切换多部作品时不丢失先前进度
  function sendProgressReport(report: PendingProgressReport) {
    if (!isSessionValid(report.epoch, report.uid)) return
    if (!(report.page > 0 && report.source && report.sourceId)) return
    api.saveReadingProgress(report.source, report.sourceId, report.page).catch((err: unknown) => {
      // 401/403 鉴权或权限拒绝不得降级写入离线队列，避免跨身份或失效凭证反复回放
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        return
      }
      if (!isSessionValid(report.epoch, report.uid)) return
      void recordOfflineAction('reading_progress', {
        source: report.source,
        sourceId: report.sourceId,
        page: report.page,
      })
    })
  }

  const flushPendingReports = useDebounceFn(() => {
    const reports = Array.from(pendingReports.values())
    pendingReports.clear()
    for (const report of reports) {
      sendProgressReport(report)
    }
  }, LAST_READ_SAVE_DEBOUNCE_MS)

  const scheduleReport = (page: number) => {
    if (!canSyncWithServer()) return
    if (!(page > 0 && s.value && sid.value)) return
    const report: PendingProgressReport = {
      source: s.value,
      sourceId: sid.value,
      page,
      epoch: sessionEpoch,
      uid: uid.value,
    }
    pendingReports.set(`${report.uid}:${report.source}/${report.sourceId}`, report)
    void flushPendingReports()
  }

  // 会话切换/登出/401 时立即作废并取消未落盘的防抖上报，防止卸载 flushProgress 跨身份误入队
  const stopSessionReset = onSessionReset(() => {
    sessionEpoch++
    pendingReports.clear()
    flushPendingReports.cancel()
    activeProgressFetch?.abort()
    activeProgressFetch = null
  })

  // 1. 初始化或切换用户/作品时向后端拉取最新进度并基于时间戳执行 LWW 双向对齐
  watch(
    [s, sid, uid],
    async ([curS, curSid, curUid]) => {
      if (!curS || !curSid) return
      if (shouldSkipInitialFetch) {
        shouldSkipInitialFetch = false
        return
      }
      if (!canSyncWithServer(curUid)) return
      const capturedEpoch = sessionEpoch
      const controller = new AbortController()
      activeProgressFetch?.abort()
      activeProgressFetch = controller
      onWatcherCleanup(() => {
        controller.abort()
        if (activeProgressFetch === controller) activeProgressFetch = null
      })
      try {
        const prog = await api.getReadingProgress(curS, curSid, {
          priority: 'low',
          signal: controller.signal,
        })
        if (!isSessionValid(capturedEpoch, curUid) || s.value !== curS || sid.value !== curSid) {
          return
        }
        const serverPage = prog?.last_page ?? 0
        const serverTime = prog?.updated_at || 0
        const localTime = lastUpdated.value || 0
        // 仅在服务端记录严格晚于端侧最后翻页时间，或端侧尚无有效时间戳记录时对齐服务端进度；
        // 直接写入内部 storage，绝不经由对外 setter 覆盖 lastUpdated 或触发回声上报；
        // 若端侧最后更新晚于服务端（如故意从头重读、刚离线翻页或服务端尚无记录 serverPage === 0），坚守端侧真理源并触发补报
        if (serverPage > 0 && (serverTime > localTime || localTime === 0)) {
          storage.value = serverPage
          lastUpdated.value = serverTime || Math.floor(Date.now() / 1000)
        } else if (storage.value > 0 && (serverPage === 0 || localTime > serverTime)) {
          scheduleReport(storage.value)
        }
      } catch {
        /* offline or network error */
      }
    },
    { immediate: true },
  )

  // 对外暴露可写计算 Ref：仅当调用方主动写入新页码时更新时间戳并防抖上报，
  // 彻底隔离服务端 LWW 回写、切作品/切用户切键重载与跨标签页 storage 同步，杜绝回声 POST 与时间戳污染
  const lastRead = computed<number>({
    get: () => storage.value,
    set: (newPage: number) => {
      const oldPage = storage.value
      storage.value = newPage
      if (newPage > 0 && newPage !== oldPage) {
        const nowSec = Math.floor(Date.now() / 1000)
        if (lastUpdated.value !== nowSec) {
          lastUpdated.value = nowSec
        }
        scheduleReport(newPage)
      }
    },
  })

  const flushProgress = () => {
    if (!canSyncWithServer()) {
      pendingReports.clear()
      flushPendingReports.cancel()
      return
    }
    if (pendingReports.size > 0) {
      flushPendingReports.flush()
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
    stopSessionReset()
    flushProgress()
    flushPendingReports.cancel()
  })

  return lastRead
}
