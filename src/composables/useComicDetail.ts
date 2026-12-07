/**
 * @file useComicDetail.ts
 * @description 漫画详情生命周期、SWR 内存态占位、离线容错与后台任务对齐 Composable。
 *
 * 领域契约（GLOSSARY.md）：
 * 1. 详情元数据内存态热复用（Detail In-memory SWR Cache）：
 *    优先命中 Pinia Store 内存中的完整详情或概要占位（createPlaceholderDetail），
 *    消除跨路由跳转的白屏/骨架屏二次闪烁与重复 JSON 反序列化；
 * 2. 严格任务驱动轮询（Job-driven Polling / ADR 0010）：
 *    仅在后台明确存在活跃下载任务（job.running === true）时对齐任务状态；
 * 3. 离线容错与降级自愈：
 *    网络断开或请求失败时，兜底从本地 IndexedDB 还原完整作品结构；
 * 4. 系统事件响应：
 *    侦听全局 SSE 与跨标签页广播，原地同步收藏与数据变动，避免不必要的大 JSON 重拉。
 */

import { onBeforeUnmount, ref, shallowRef, triggerRef, watch, type Ref, type ShallowRef } from 'vue'
import {
  api,
  ApiError,
  clearApiDetailCache,
  onAuthSuccess,
  onSessionReset,
  peekCachedDetail,
} from '@/api/client'
import { normalizeSessionIdentity, useAuth } from '@/composables/useAuth'
import { useToast } from '@/composables/useToast'
import { useSystemEvents } from '@/composables/useSystemEvents'
import { useLibraryStore, createPlaceholderDetail } from '@/stores/library'
import { deleteCachedComicDetail } from '@/utils/offlineDb'
import type { CacheJob, ComicDetail } from '@/types'

/**
 * useComicDetail 入参依赖配置
 */
export interface UseComicDetailOptions {
  /** 漫画来源渠道（如 'jm', 'picacg', 'local'） */
  source: Ref<string>
  /** 作品唯一车号/标识 */
  sourceId: Ref<string>
  /** 远程数据拉取成功后的回调（例如预热图片或章节切片） */
  onLoaded?: (detail: ComicDetail) => void
  /** 命中本地 IndexedDB 离线降级时的回调 */
  onFallback?: (fallback: ComicDetail) => void
  /** 缓存任务状态对齐回调 */
  onSyncJobState?: (job: CacheJob) => void
  /** 加载彻底失败后的异常回调 */
  onError?: (error: unknown) => void
}

/**
 * useComicDetail 返回契约
 */
export interface UseComicDetailReturn {
  /** 响应式漫画详情实体（采用 shallowRef 避免数千页 PageRecord 深度 Proxy 代理风暴） */
  detail: ShallowRef<ComicDetail | null>
  /** 是否处于初次加载/刷新中 */
  loading: Ref<boolean>
  /** 当前 detail 是否仍为书架概要构造的轻量占位态（尚未收到真实详情） */
  isPlaceholder: Ref<boolean>
  /** 占位态下详情加载失败且无离线完整详情时的错误说明 */
  loadError: Ref<string>
  /** 手动触发详情加载（支持静默与绕过缓存） */
  load: (silent?: boolean, bypassCache?: boolean) => Promise<void>
}

/**
 * 漫画详情聚合管理 Hook
 * @param options 依赖选项
 * @returns 详情实体与生命周期控制接口
 */
export function useComicDetail(options: UseComicDetailOptions): UseComicDetailReturn {
  const { source, sourceId, onLoaded, onFallback, onSyncJobState, onError } = options

  const store = useLibraryStore()
  const { userId, authenticated, role, reauthenticating } = useAuth()
  const initialIdentity = normalizeSessionIdentity(authenticated.value, role.value, userId.value)
  const { toast } = useToast()
  const { lastLibraryEvent } = useSystemEvents()

  // SWR 即时占位：优先同步命中 Store 或已解析的悬停预取快照（零闪烁），未命中再退化至无页数组轻量概要占位
  const cachedSummary = store.byId(source.value, sourceId.value)
  const existingDetail =
    store.getDetail(source.value, sourceId.value) ?? peekCachedDetail(source.value, sourceId.value)
  const detail = shallowRef<ComicDetail | null>(
    existingDetail ??
      (cachedSummary ? createPlaceholderDetail(cachedSummary, { includePages: false }) : null),
  )
  const isPlaceholder = ref(!existingDetail && Boolean(cachedSummary))
  const loadError = ref('')
  const loading = ref(!detail.value)
  let loadAbortController: AbortController | null = null
  let sessionEpoch = 0
  let pendingReauthReload = false

  const stopSessionReset = onSessionReset(() => {
    sessionEpoch += 1
    pendingReauthReload = true
    if (loadAbortController) {
      loadAbortController.abort()
      loadAbortController = null
    }
    detail.value = null
    isPlaceholder.value = false
    loadError.value = ''
    loading.value = Boolean(reauthenticating.value && authenticated.value)
  })

  // 真实 401 链路中 http.ts 先广播 onSessionReset 再触发 onUnauthorized 置 reauthenticating=true；
  // 同步响应续登态变化：续登期间维持 loading=true 消除空白闪烁，续登失败或退回未登录时归零 loading=false
  watch(
    [reauthenticating, authenticated],
    ([isReauthing, isAuthed]) => {
      if (!pendingReauthReload) return
      if (isReauthing && isAuthed) {
        loading.value = true
      } else if (!loadAbortController) {
        loading.value = false
      }
    },
    { flush: 'sync' },
  )

  // 瞬时 401 静默续登回同一身份时原地重载详情，避免 ComicDetailView / ChapterView 永久白屏；异身份由 App :key 重建
  const stopAuthSuccess = onAuthSuccess(() => {
    if (!pendingReauthReload) return
    if (
      authenticated.value &&
      normalizeSessionIdentity(authenticated.value, role.value, userId.value) === initialIdentity
    ) {
      pendingReauthReload = false
      void load(false, true)
    } else {
      pendingReauthReload = false
      if (!loadAbortController) {
        loading.value = false
      }
    }
  })

  /**
   * 执行远端或本地详情拉取
   * @param silent 是否静默刷新（不闪现骨架屏）
   * @param bypassCache 是否强制绕过客户端内存缓存重查后端
   */
  async function load(silent = false, bypassCache = false): Promise<void> {
    const reqSource = source.value
    const reqSourceId = sourceId.value
    if (!reqSource || !reqSourceId) return
    const reqUserId = userId.value
    const epoch = sessionEpoch
    pendingReauthReload = false
    if (loadAbortController) {
      loadAbortController.abort()
    }
    const controller = new AbortController()
    loadAbortController = controller
    loadError.value = ''

    if (!silent && !detail.value) {
      loading.value = true
    }

    try {
      // 并行拉取详情与后台缓存任务状态，消除串行等待一个完整 RTT
      const jobPromise = onSyncJobState
        ? api.cacheJob(reqSource, reqSourceId, { signal: controller.signal }).catch(() => null)
        : Promise.resolve(null)

      const data = await api.detail(reqSource, reqSourceId, {
        signal: controller.signal,
        bypassCache,
      })
      if (controller.signal.aborted || epoch !== sessionEpoch) return

      detail.value = data
      isPlaceholder.value = false
      loadError.value = ''
      store.setDetail(data, reqUserId)
      onLoaded?.(data)

      // 严格任务驱动轮询：同步后台活跃缓存任务（已并行发起，此处仅消费结果）
      if (onSyncJobState) {
        const job = await jobPromise
        if (job && !controller.signal.aborted && epoch === sessionEpoch) {
          onSyncJobState(job)
        }
      }
    } catch (err) {
      if (controller.signal.aborted || epoch !== sessionEpoch) return

      // 401/403/404 属于鉴权失效、越权隔离或作品已删除：严禁回退离线缓存，403/404 仅驱逐当前用户缓存
      const isAuthOrMissingError =
        err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)
      if (isAuthOrMissingError) {
        if (err.status === 401 && reauthenticating.value) {
          // 瞬态 401 正在后台静默续登：原地等待 onAuthSuccess 重载，避免空白闪屏或错误弹窗
          pendingReauthReload = true
          detail.value = null
          isPlaceholder.value = false
          loadError.value = ''
          loading.value = true
          return
        }
        if (err.status === 403 || err.status === 404) {
          store.removeDetail(reqSource, reqSourceId)
          clearApiDetailCache(reqSource, reqSourceId)
          void deleteCachedComicDetail(reqSource, reqSourceId, reqUserId)
        }
        detail.value = null
        isPlaceholder.value = false
        loadError.value = err.message
        if (onError) {
          onError(err)
        } else {
          toast(err.message, 'error')
        }
        return
      }

      // 离线容错降级：仅命中真实 IndexedDB 完整离线详情时才静默接管，绝不静默卡死在假 0 页占位态
      const offlineDetail = await store.getOrFetchOfflineDetail(reqSource, reqSourceId, reqUserId)
      if (controller.signal.aborted || epoch !== sessionEpoch) return

      if (offlineDetail) {
        detail.value = offlineDetail
        isPlaceholder.value = false
        loadError.value = ''
        onFallback?.(offlineDetail)
        return
      }

      const msg = err instanceof Error ? err.message : String(err)
      if (detail.value) {
        if (isPlaceholder.value) {
          loadError.value = msg
          toast(msg, 'error')
        } else if (!silent) {
          toast(msg, 'error')
        }
        return
      }

      if (onError) {
        onError(err)
      } else {
        toast(msg, 'error')
      }
    } finally {
      if (loadAbortController === controller) {
        if (epoch === sessionEpoch && !pendingReauthReload) {
          loading.value = false
        }
        loadAbortController = null
      }
    }
  }

  // 跨漫画切换时重新挂载 SWR 占位并重新拉取
  watch(
    () => [source.value, sourceId.value],
    () => {
      const summary = store.byId(source.value, sourceId.value)
      const existing =
        store.getDetail(source.value, sourceId.value) ??
        peekCachedDetail(source.value, sourceId.value)
      detail.value =
        existing ?? (summary ? createPlaceholderDetail(summary, { includePages: false }) : null)
      isPlaceholder.value = !existing && Boolean(summary)
      loadError.value = ''
      loading.value = !detail.value
      void load()
    },
  )

  // 侦听全局系统事件
  watch(lastLibraryEvent, (event) => {
    if (!event) return
    if (
      (!event.source || event.source === source.value) &&
      (!event.source_id || event.source_id === sourceId.value)
    ) {
      // 收藏轻量状态变动由各模块就地消化
      if (event.action === 'favorite_changed') {
        if (detail.value?.meta && typeof event.favorite === 'boolean') {
          detail.value.meta.favorite = event.favorite
          triggerRef(detail)
        }
        return
      }
      if (event.action === 'reading_progress_changed') {
        return
      }
      void load(true, true)
    }
  })

  onBeforeUnmount(() => {
    stopSessionReset()
    stopAuthSuccess()
    pendingReauthReload = false
    if (loadAbortController) {
      loadAbortController.abort()
      loadAbortController = null
    }
  })

  return {
    detail,
    loading,
    isPlaceholder,
    loadError,
    load,
  }
}
