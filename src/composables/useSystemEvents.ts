import { computed, ref, watch } from 'vue'
import {
  createGlobalState,
  useBroadcastChannel,
  useDocumentVisibility,
  useNetwork,
  useTimeoutFn,
} from '@vueuse/core'
import { api, clearApiDetailCache, onSessionReset } from '@/api/client'
import { normalizeSessionIdentity, useAuth } from '@/composables/useAuth'
import { usePwaUpdate } from '@/composables/usePwaUpdate'
import router from '@/router'
import { useLibraryStore } from '@/stores/library'
import { deleteCachedComicDetail, removeOfflineActionsForComic } from '@/utils/offlineDb'

export const MAX_SSE_RETRY_ATTEMPTS = 10
export const TASK_TEARDOWN_COOLDOWN_MS = 5000 // 5 seconds graceful teardown cooldown
export const BROADCAST_CHANNEL_NAME = 'paper-room'
const SSE_RETRY_BASE_DELAY_MS = 2000
const SSE_RETRY_MAX_DELAY_MS = 30_000
const SSE_RETRY_JITTER_MS = 1000
const SSE_RETRY_BACKOFF_MULTIPLIER = 1.5

/**
 * 统一的后台异步任务标识构造工厂，约束跨组件任务 ID 契约
 */
export const getTaskId = {
  import: (source: string, sourceId: string) => `import:${source}/${sourceId}`,
  cache: (source: string, sourceId: string) => `cache:${source}/${sourceId}`,
  chapter: (source: string, sourceId: string, chapterId: string) =>
    `chapter:${source}/${sourceId}/${chapterId}`,
  liveCache: () => 'library:live-cache',
} as const

export interface LibraryChangedEvent {
  action?: string
  source?: string
  source_id?: string
  chapter_id?: string
  favorite?: boolean
  last_page?: number
  timestamp?: number
  /** 本地多标签页广播附加的会话身份指纹，防止跨角色/跨账号串台 */
  sessionIdentity?: string
}

/**
 * 纸间任务驱动型单向系统事件流（Task-Driven SSE）与本地多标签页广播
 *
 * 核心架构契约：
 * 1. 任务驱动按需拉起：平时全站常态保持断开，0 挂起、0 pending 请求；仅在有活跃异步任务（如导入、缓存）时动态建立连接；
 * 2. 平滑防抖注销冷却：全部活跃任务结束后，延迟 5 秒（TASK_TEARDOWN_COOLDOWN_MS）再切断，避免连环任务频繁反复握手；
 * 3. 沉浸阅读自动避让：进入阅读器（/read/...）自动断开，倾斜内网并发带宽，退出时自愈对齐；
 * 4. 视口与离线按需休眠：离开视口（hidden）或离线主动切断，任务完毕平滑冷却断开，彻底杜绝挂机误掐断长耗时下载；
 * 5. 唤醒静默对齐：从休眠或阅读器唤醒重连后，自动执行 reconcileState() 补齐事件盲区；
 * 6. 本地多标签页零网络同步：基于 VueUse useBroadcastChannel（'paper-room'），单设备内跨 Tab 变动 0 流量、0 延迟直达。
 */
export const useSystemEvents = createGlobalState(() => {
  const isConnected = ref(false)
  const isSleeping = ref(false)
  const lastLibraryEvent = ref<LibraryChangedEvent | null>(null)

  // 活跃异步任务集合（以任务唯一标识存储，如 'import:jm/123', 'cache:jm/123'）
  const activeTasks = ref<Set<string>>(new Set())
  // 5 秒平滑防抖冷却状态
  const isCoolingDown = ref(false)

  const { start: startTeardownCooldown, stop: stopTeardownCooldown } = useTimeoutFn(
    () => {
      isCoolingDown.value = false
    },
    TASK_TEARDOWN_COOLDOWN_MS,
    { immediate: false },
  )

  const visibility = useDocumentVisibility()
  const { isOnline } = useNetwork()
  const { checkForUpdate } = usePwaUpdate()
  const { authRequired, authenticated, role, userId, isDirectPass } = useAuth()

  function getCurrentSessionIdentity(): string {
    return normalizeSessionIdentity(authenticated.value, role.value, userId.value)
  }

  function isEventsBlockedByAuth(): boolean {
    return (authRequired.value && !authenticated.value) || isDirectPass.value
  }

  let eventSource: EventSource | null = null
  const reconnectDelay = ref(SSE_RETRY_BASE_DELAY_MS)
  const {
    isPending: isReconnectPending,
    start: startReconnectTimer,
    stop: stopReconnectTimer,
  } = useTimeoutFn(
    () => {
      if (shouldBeConnected.value) {
        startEventSource()
      }
    },
    reconnectDelay,
    { immediate: false },
  )
  let retryAttempts = 0
  let hasConnectedOnce = false
  let lastReconcileTime = 0
  let hiddenSince: number | null = null
  let sessionEpoch = 0
  const RECONCILE_THROTTLE_MS = 3000
  const DETAIL_CACHE_CLEAR_AWAY_MS = 30_000

  // 本地多标签页零网络通信管道（同源标签页直连）
  const {
    data: localBroadcastData,
    post: postLocalBroadcast,
    isSupported: isBroadcastSupported,
  } = useBroadcastChannel<LibraryChangedEvent, LibraryChangedEvent>({
    name: BROADCAST_CHANNEL_NAME,
  })

  // 判定当前是否处于阅读器沉浸路由
  const isReaderRoute = computed(() => {
    const route = router.currentRoute.value
    return Boolean(route?.name === 'reader' || route?.path?.includes('/read/'))
  })

  // 活跃任务数与判定
  const activeTaskCount = computed(() => activeTasks.value.size)
  const hasActiveTasks = computed(() => activeTasks.value.size > 0)

  // 动态派生当前是否应该保持 SSE 物理连接（100% 任务驱动与平滑冷却）
  const shouldBeConnected = computed(() => {
    const hasActiveIntent = hasActiveTasks.value || isCoolingDown.value
    return (
      hasActiveIntent &&
      !isEventsBlockedByAuth() &&
      isOnline.value &&
      visibility.value === 'visible' &&
      !isReaderRoute.value
    )
  })

  /**
   * 清除平滑防抖冷却定时器
   */
  function clearTeardownCooldown(): void {
    stopTeardownCooldown()
    isCoolingDown.value = false
  }

  /**
   * 登记一项活跃后台任务，即刻动态拉起或维持 SSE 长连接通道
   * @param taskId 任务唯一标识（如 'import:jm/12345'）
   */
  function beginTask(taskId: string): void {
    clearTeardownCooldown()
    if (!activeTasks.value.has(taskId)) {
      const next = new Set(activeTasks.value)
      next.add(taskId)
      activeTasks.value = next
    }
    // 防死锁自愈：若当前满足连接意图，但此前重试耗尽导致 eventSource 已经为 null 且无重试定时器，主动自愈拉起
    if (shouldBeConnected.value && !eventSource && !isReconnectPending.value) {
      retryAttempts = 0
      startEventSource()
    }
  }

  /**
   * 注销一项后台任务。当所有活跃任务归零后，启动 5 秒防抖冷却，超时自动断开长连接
   * @param taskId 任务唯一标识
   */
  function endTask(taskId: string): void {
    if (activeTasks.value.has(taskId)) {
      const next = new Set(activeTasks.value)
      next.delete(taskId)
      activeTasks.value = next
    }
    if (activeTasks.value.size === 0 && (isConnected.value || eventSource !== null)) {
      clearTeardownCooldown()
      isCoolingDown.value = true
      startTeardownCooldown()
    }
  }

  /**
   * 统一消费书库变更事件（供 SSE 远程广播与本地 BroadcastChannel 共同复用）
   */
  function handleLibraryChanged(data: LibraryChangedEvent): void {
    if (!data || isEventsBlockedByAuth()) return

    // 任务完成或单批结束事件优先对齐并解除对应任务（确保任务生命周期解耦于 store 刷新）
    if (
      (data.action === 'cache_complete' || data.action === 'cache_partial') &&
      data.source &&
      data.source_id
    ) {
      endTask(getTaskId.cache(data.source, data.source_id))
      endTask(getTaskId.import(data.source, data.source_id))
    }
    if (
      (data.action === 'chapter_cache_complete' || data.action === 'chapter_cache_partial') &&
      data.source &&
      data.source_id &&
      data.chapter_id
    ) {
      endTask(getTaskId.chapter(data.source, data.source_id, data.chapter_id))
    }

    try {
      const libraryStore = useLibraryStore()

      // 同源多标签页收藏状态秒级原地同步（0 流量、免整表重绘）
      if (
        data.action === 'favorite_changed' &&
        data.source &&
        data.source_id &&
        typeof data.favorite === 'boolean'
      ) {
        libraryStore.setFavoriteLocal(data.source, data.source_id, data.favorite)
        lastLibraryEvent.value = data
        return
      }

      // 同源多标签页阅读进度秒级原地同步（0 流量、免整表重绘）
      if (
        data.action === 'reading_progress_changed' &&
        data.source &&
        data.source_id &&
        typeof data.last_page === 'number'
      ) {
        libraryStore.setReadingProgressLocal(data.source, data.source_id, data.last_page)
        lastLibraryEvent.value = data
        return
      }

      if (data.source && data.source_id) {
        if (data.action === 'delete') {
          void deleteCachedComicDetail(data.source, data.source_id)
          void removeOfflineActionsForComic(data.source, data.source_id)
        }
        clearApiDetailCache(data.source, data.source_id)
        libraryStore.removeDetail(data.source, data.source_id)
      } else {
        clearApiDetailCache()
      }
      lastLibraryEvent.value = data
      // 在书架页时由 useLibrarySync 携带当前筛选条件接管刷新，避免与 libraryStore.load 双重并发请求
      const handledByShelfSync =
        router.currentRoute.value?.name === 'library' &&
        (data.action === 'import' ||
          data.action === 'delete' ||
          data.action === 'reconcile' ||
          data.action === 'update_metadata')
      if (!handledByShelfSync) {
        void libraryStore.load(true)
      }
    } catch {
      // 静默容错
    }
  }

  // 监听来自同源其他标签页的本地广播，0 毫秒零流量同步（严格按会话身份指纹隔离；flush: 'sync' 防止同 tick 多条广播被覆写丢弃）
  watch(
    localBroadcastData,
    (incoming) => {
      if (!incoming || isEventsBlockedByAuth()) return
      const currentIdentity = getCurrentSessionIdentity()
      if (!incoming.sessionIdentity || incoming.sessionIdentity !== currentIdentity) {
        return
      }
      handleLibraryChanged(incoming)
    },
    { flush: 'sync' },
  )

  /**
   * 向同源其他标签页广播本地书库变动（不占用后端长连接与网络带宽）
   * @param event 变更事件体
   */
  function broadcastLocalChange(event: LibraryChangedEvent): void {
    if (isEventsBlockedByAuth()) return
    if (isBroadcastSupported.value) {
      try {
        postLocalBroadcast({
          ...event,
          sessionIdentity: getCurrentSessionIdentity(),
        })
      } catch {
        // 跨上下文通信失败静默降级
      }
    }
  }

  /**
   * 与后端 /api/cache/jobs 真实运行任务对齐，清理因离线/阅读器避让期间丢失完成事件导致的僵尸任务
   */
  async function reconcileActiveTasks(): Promise<void> {
    if (activeTasks.value.size === 0 || isEventsBlockedByAuth()) return
    const epoch = sessionEpoch
    try {
      const jobs = await api.cacheJobs()
      if (epoch !== sessionEpoch || isEventsBlockedByAuth()) return
      const running = jobs.filter((j) => j.running)
      const runningMap = new Set<string>()
      for (const job of running) {
        if (job.chapter_id) {
          runningMap.add(getTaskId.chapter(job.source, job.source_id, job.chapter_id))
        } else {
          runningMap.add(getTaskId.cache(job.source, job.source_id))
          runningMap.add(getTaskId.import(job.source, job.source_id))
        }
      }

      for (const taskId of activeTasks.value) {
        if (taskId === getTaskId.liveCache()) {
          if (running.length === 0) {
            endTask(taskId)
          }
          continue
        }
        if (
          taskId.startsWith('cache:') ||
          taskId.startsWith('import:') ||
          taskId.startsWith('chapter:')
        ) {
          if (!runningMap.has(taskId)) {
            endTask(taskId)
          }
        }
      }
    } catch {
      // 容错降级
    }
  }

  /**
   * 休眠或重连建立成功后，执行静默对齐补齐期间可能遗漏的事件（3s 防抖节流）
   */
  async function reconcileState(options: { clearDetailCache?: boolean } = {}): Promise<void> {
    if (isEventsBlockedByAuth()) return
    const now = Date.now()
    if (now - lastReconcileTime < RECONCILE_THROTTLE_MS) {
      return
    }
    lastReconcileTime = now
    const epoch = sessionEpoch

    try {
      await reconcileActiveTasks()
      if (epoch !== sessionEpoch || isEventsBlockedByAuth()) return

      // 沉浸阅读路由内切回标签页仅清理僵尸任务，不清空详情缓存也不发起书架全量请求，避免干扰翻页
      if (isReaderRoute.value) {
        return
      }

      if (options.clearDetailCache !== false) {
        clearApiDetailCache()
      }
      lastLibraryEvent.value = { action: 'reconcile', timestamp: now }

      // 在书架页时由 useLibrarySync 统一响应 lastLibraryEvent 刷新，消除双重 /api/library 并发请求
      if (router.currentRoute.value?.name !== 'library') {
        const libraryStore = useLibraryStore()
        await libraryStore.load(true)
        if (epoch !== sessionEpoch || isEventsBlockedByAuth()) return
      }

      // 若对齐后仍应连接但此前由于离线/重试耗尽处于断开状态，自愈拉起
      if (shouldBeConnected.value && !eventSource && !isReconnectPending.value) {
        retryAttempts = 0
        startEventSource()
      }
    } catch {
      // 对齐失败静默降级
    }
  }

  // 视口激活回源校验：遵循 3s 节流即时同步书架（确保扩展/手机端刚导入的漫画切回立即可见）；
  // 短时切出（<30s 且无后台任务）保留 50 项详情内存 LRU，长时切出或有活跃任务时一并清空详情缓存。
  watch(visibility, (state) => {
    if (state === 'hidden') {
      hiddenSince = Date.now()
      return
    }
    if (state === 'visible' && isOnline.value) {
      const awayMs = hiddenSince !== null ? Date.now() - hiddenSince : 0
      hiddenSince = null
      void reconcileState({
        clearDetailCache: hasActiveTasks.value || awayMs >= DETAIL_CACHE_CLEAR_AWAY_MS,
      })
    }
  })

  function startEventSource(): void {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return
    if (eventSource) return

    try {
      eventSource = new EventSource('/api/events/stream', {
        withCredentials: true,
      })

      eventSource.onopen = () => {
        isConnected.value = true
        isSleeping.value = false
        retryAttempts = 0
        stopReconnectTimer()
        // 如果此前已成功连过且处于重新唤醒阶段，执行静默状态补齐
        if (hasConnectedOnce) {
          void reconcileState()
        }
        hasConnectedOnce = true
      }

      eventSource.addEventListener('system_version', () => {
        void checkForUpdate()
      })

      eventSource.addEventListener('library_changed', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data) as LibraryChangedEvent
          handleLibraryChanged(data)
        } catch {
          // 静默容错
        }
      })

      eventSource.onerror = () => {
        isConnected.value = false
        if (eventSource) {
          eventSource.close()
          eventSource = null
        }
        // 指数平滑退避自动重连（仅在仍应连接时重试）
        if (
          shouldBeConnected.value &&
          !isReconnectPending.value &&
          retryAttempts < MAX_SSE_RETRY_ATTEMPTS
        ) {
          reconnectDelay.value = Math.min(
            SSE_RETRY_MAX_DELAY_MS,
            SSE_RETRY_BASE_DELAY_MS * SSE_RETRY_BACKOFF_MULTIPLIER ** retryAttempts +
              Math.random() * SSE_RETRY_JITTER_MS,
          )
          retryAttempts += 1
          startReconnectTimer()
        }
      }
    } catch {
      isConnected.value = false
    }
  }

  function teardownEventSource(sleeping = false): void {
    stopReconnectTimer()
    if (eventSource) {
      eventSource.close()
      eventSource = null
    }
    isConnected.value = false
    isSleeping.value = sleeping
  }

  /**
   * 显式注销并切断系统事件流（重置活跃任务、冷却定时器与末次事件快照）
   */
  function disconnect(): void {
    sessionEpoch += 1
    clearTeardownCooldown()
    activeTasks.value = new Set()
    lastLibraryEvent.value = null
    retryAttempts = 0
    hasConnectedOnce = false
    lastReconcileTime = 0
    hiddenSince = null
    teardownEventSource(false)
  }

  onSessionReset(disconnect)

  // 监听动态连接意图：在条件变更时自适应连接或优雅挂起
  watch(
    shouldBeConnected,
    (shouldConnect) => {
      if (shouldConnect) {
        retryAttempts = 0
        startEventSource()
      } else if (hasActiveTasks.value) {
        // 仍处于活跃意图，但进入了避让条件（阅读器/隐藏/离线）
        teardownEventSource(true)
      } else {
        teardownEventSource(false)
      }
    },
    { immediate: false },
  )

  return {
    isConnected,
    isSleeping,
    shouldBeConnected,
    isReaderRoute,
    activeTaskCount,
    hasActiveTasks,
    isCoolingDown,
    lastLibraryEvent,
    beginTask,
    endTask,
    broadcastLocalChange,
    handleLibraryChanged,
    disconnect,
    reconcileState,
    reconcileActiveTasks,
  }
})
