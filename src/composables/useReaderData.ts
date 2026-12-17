/**
 * @file useReaderData.ts
 * @description 阅读器数据加载、生命周期竞态隔离与路由状态同步组合式函数。
 *
 * 核心职责：
 * 1. 漫画详情数据拉取（`api.detail`）与 `AbortController` 竞态取消；
 * 2. 路由参数解析（`source`, `sourceId`, `scopeId`）与 404/网络异常 Toast 容错拦截；
 * 3. 漫画车号变更防御性响应（`[source, sourceId]` 监听重新拉取）；
 * 4. 阅读历史页码（`lastRead`）响应式同步；
 * 5. 详情页/子路由返回路径（`backTarget` / `backToDetail`）计算与导航。
 */

import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
  type ShallowRef,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  api,
  ApiError,
  clearApiDetailCache,
  onAuthSuccess,
  onSessionReset,
  peekCachedDetail,
} from '@/api/client'
import { useToast } from '@/composables/useToast'
import { useLastRead } from '@/composables/useLastRead'
import { useIllustrationPool } from '@/composables/useIllustrationPool'
import { useReadingSession } from '@/composables/useReadingSession'
import { useLibraryStore, createPlaceholderDetail } from '@/stores/library'
import { normalizeSessionIdentity, useAuth } from '@/composables/useAuth'
import { deleteCachedComicDetail } from '@/utils/offlineDb'
import type { ComicDetail } from '@/types'

/**
 * `useReaderData` 初始化依赖项契约
 */
export interface UseReaderDataOptions {
  /** 详情数据成功加载并就绪时的回调函数 */
  onLoaded?: (detail: ComicDetail, initialPageOverride?: number) => void | Promise<void>
}

/**
 * `useReaderData` 返回值契约
 */
export interface UseReaderDataReturn {
  /** 漫画元数据详情（加载中为 null，采用 shallowRef 杜绝大批量页码深度代理开销） */
  detail: ShallowRef<ComicDetail | null>
  /** 全局初次加载状态指示 */
  loading: Ref<boolean>
  /** 冷启动会话恢复正在并发对齐服务端进度 */
  aligningResume: Ref<boolean>
  /** 随机看板插画变体序号或路径 */
  loadingVariant: Ref<string>
  /** 漫画数据源 Provider 名称（如 'jm' / 'local'） */
  source: ComputedRef<string>
  /** 漫画唯一 ID */
  sourceId: ComputedRef<string>
  /** 当前锁定的章节 ID（无则为整本全局） */
  scopeId: Ref<string | null>
  /** 返回详情页/子路由的目标 URL */
  backTarget: ComputedRef<string>
  /** 返回详情页/子路由的方法 */
  backToDetail: () => void
  /** 继续阅读持久化页码 Ref */
  lastRead: Ref<number>
  /** 手动重新加载当前漫画数据 */
  loadDetail: () => Promise<void>
}

/**
 * 阅读器数据流与路由状态同步 Hook
 * @param options 配置依赖
 * @returns 阅读器数据与路由导航状态
 */
export function useReaderData(options: UseReaderDataOptions = {}): UseReaderDataReturn {
  const { onLoaded } = options

  const route = useRoute()
  const router = useRouter()
  const { toast } = useToast()
  const { hasPendingResumeAlignment, consumePendingResumeAlignment, clearSession } =
    useReadingSession()

  const source = computed(() => String(route.params.source ?? ''))
  const sourceId = computed(() => String(route.params.sourceId ?? ''))

  const store = useLibraryStore()
  const { userId, authenticated, role, reauthenticating } = useAuth()
  const initialIdentity = normalizeSessionIdentity(authenticated.value, role.value, userId.value)

  const detail = shallowRef<ComicDetail | null>(null)
  const loading = ref(true)
  const aligningResume = ref(hasPendingResumeAlignment(source.value, sourceId.value))
  const lastRead = useLastRead(source, sourceId, { skipInitialFetch: aligningResume.value })

  const { getRandomIllustration } = useIllustrationPool()
  const loadingVariant = ref(getRandomIllustration())

  /* ---------------- 章节作用域 ---------------- */
  const scopeId = ref<string | null>(null)

  watch(
    () => route.query.chapter,
    (q) => {
      scopeId.value = typeof q === 'string' && q ? q : null
    },
    { immediate: true },
  )

  const backTarget = computed(() => {
    const chapter = route.query.chapter
    if (chapter && typeof chapter === 'string') {
      return `/comic/${source.value}/${sourceId.value}/chapter/${encodeURIComponent(chapter)}`
    }
    return `/comic/${source.value}/${sourceId.value}`
  })

  function backToDetail() {
    void router.replace(backTarget.value)
  }

  /* ---------------- 数据加载与生命周期 ---------------- */
  let readerAbortController: AbortController | null = null
  let sessionEpoch = 0
  let pendingReauthReload = false

  const stopSessionReset = onSessionReset(() => {
    sessionEpoch += 1
    pendingReauthReload = true
    if (readerAbortController) {
      readerAbortController.abort()
      readerAbortController = null
    }
    detail.value = null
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
      } else if (!readerAbortController) {
        loading.value = false
      }
    },
    { flush: 'sync' },
  )

  // 瞬时 401 静默续登回同一身份时原地重载详情，不把读者踢出当前页；切换为异身份由 App :key 重建
  const stopAuthSuccess = onAuthSuccess(() => {
    if (!pendingReauthReload) return
    if (
      authenticated.value &&
      normalizeSessionIdentity(authenticated.value, role.value, userId.value) === initialIdentity
    ) {
      pendingReauthReload = false
      void loadDetail()
    } else {
      pendingReauthReload = false
      if (!readerAbortController) {
        loading.value = false
      }
    }
  })

  /**
   * 多章节作品开卷单话作用域规范化（Scoped Chapter Canonicalization）。
   * 若作品包含多章节且未指定 `?chapter=` 作用域，根据当前阅读进度自动对齐并补齐 URL，消除全本拍平混拼；
   * 若冷启动跨端校准变更了目标页码，则原子更新路由路径与章节参数。
   *
   * @param comicData 漫画详情数据
   * @param alignedPage 冷启动校准后的目标页码（如有）
   */
  function canonicalizeChapterScope(comicData: ComicDetail, alignedPage?: number) {
    const routePage = Number.parseInt(String(route.params.page || route.query.page), 10)
    const pageChanged = alignedPage !== undefined && alignedPage > 0 && alignedPage !== routePage
    const chapters = comicData.meta?.chapters
    let matchedChapterId: string | undefined

    if (chapters && chapters.length > 1 && !scopeId.value) {
      const targetPage =
        alignedPage && alignedPage > 0
          ? alignedPage
          : routePage > 0
            ? routePage
            : lastRead.value > 0
              ? lastRead.value
              : 1
      const matched =
        chapters.find((c) => targetPage >= c.start && targetPage < c.start + c.page_count) ??
        chapters[0]
      if (matched) {
        scopeId.value = matched.id
        matchedChapterId = matched.id
      }
    }

    if (pageChanged && alignedPage !== undefined) {
      void router.replace({
        path: `/comic/${encodeURIComponent(source.value)}/${encodeURIComponent(sourceId.value)}/read/${alignedPage}`,
        query: matchedChapterId ? { ...route.query, chapter: matchedChapterId } : route.query,
      })
    } else if (matchedChapterId) {
      void router.replace({
        query: {
          ...route.query,
          chapter: matchedChapterId,
        },
      })
    }
  }

  function enterReauthReload() {
    aligningResume.value = false
    pendingReauthReload = true
    detail.value = null
    loading.value = true
  }

  async function finishReaderLoad(
    comicData: ComicDetail,
    signal: AbortSignal,
    epoch: number,
    alignedPage?: number,
  ) {
    detail.value = comicData
    canonicalizeChapterScope(comicData, alignedPage)
    if (alignedPage !== undefined && !reauthenticating.value) {
      toast(`已为您恢复上次在读：第 ${alignedPage} 页`, 'info')
    }
    if (loading.value) {
      loading.value = false
      if (onLoaded) {
        await (alignedPage !== undefined ? onLoaded(comicData, alignedPage) : onLoaded(comicData))
      }
    }
    if (signal.aborted || epoch !== sessionEpoch) return
    aligningResume.value = false
  }

  async function loadDetail() {
    const reqSource = source.value
    const reqSourceId = sourceId.value
    if (!reqSource || !reqSourceId) return
    const reqUserId = userId.value
    const epoch = sessionEpoch
    pendingReauthReload = false

    if (readerAbortController) {
      readerAbortController.abort()
    }
    const controller = new AbortController()
    readerAbortController = controller

    const resumeAlignPromise = consumePendingResumeAlignment(reqSource, reqSourceId)
    aligningResume.value = Boolean(resumeAlignPromise)

    // 内存缓存秒级直出：同时覆盖 Pinia Store 与 HTTP 层 peekCachedDetail 缓存（PITFALLS #192），
    // 在 onMounted 同帧内与 onLoaded(initReaderView) 原子落地，避免多章节/续读首帧误挂错误页码；
    // 冷启动恢复携带并发进度校准期间保持 loading=true，待校准页码落定后再一次性揭晓画卷。
    const cached =
      store.getDetail(reqSource, reqSourceId) ?? peekCachedDetail(reqSource, reqSourceId)
    if (cached && !resumeAlignPromise) {
      detail.value = cached
      canonicalizeChapterScope(cached)
      loading.value = false
      if (onLoaded) {
        void onLoaded(cached)
      }
    } else {
      // 切至未缓存作品时先清空旧作品 detail，避免请求失败误命中旧作品 SWR 保活分支导致 loading 永久卡死
      if (!cached) {
        detail.value = null
      }
      loading.value = true
    }

    let alignedPage: number | undefined
    try {
      const detailPromise = api.detail(reqSource, reqSourceId, { signal: controller.signal })
      let data: ComicDetail
      if (resumeAlignPromise) {
        const [detailRes, alignRes] = await Promise.allSettled([detailPromise, resumeAlignPromise])
        if (controller.signal.aborted || epoch !== sessionEpoch) return
        if (alignRes.status === 'fulfilled') {
          if (alignRes.value.status === 'abort') {
            controller.abort()
            if (reauthenticating.value) {
              enterReauthReload()
            }
            return
          }
          if (alignRes.value.status === 'redirect_home') {
            // 保持 aligningResume = true 与 loading = true 至卸载，既防 useReaderSync 刷盘复活已完结/已清除会话，也避免跳回首页前闪出空视口
            detail.value = null
            controller.abort()
            void router.replace('/')
            return
          }
          alignedPage = alignRes.value.page
        }
        if (detailRes.status === 'rejected') {
          throw detailRes.reason
        }
        data = detailRes.value
      } else {
        data = await detailPromise
      }

      if (controller.signal.aborted || epoch !== sessionEpoch) return
      store.setDetail(data, reqUserId)
      await finishReaderLoad(data, controller.signal, epoch, alignedPage)
    } catch (e) {
      if (controller.signal.aborted || epoch !== sessionEpoch) return

      // 401/403/404 属于鉴权失效、越权隔离或作品已删除：严禁保活旧缓存或降级离线副本
      const isAuthOrMissingError =
        e instanceof ApiError && (e.status === 401 || e.status === 403 || e.status === 404)
      if (isAuthOrMissingError) {
        if (e.status === 401 && reauthenticating.value) {
          // 瞬态 401 正在后台静默续登：原地等待 onAuthSuccess 重载，避免误把读者踢回详情页
          enterReauthReload()
          return
        }
        if (e.status === 403 || e.status === 404) {
          store.removeDetail(reqSource, reqSourceId)
          clearApiDetailCache(reqSource, reqSourceId)
          void deleteCachedComicDetail(reqSource, reqSourceId, reqUserId)
          if (resumeAlignPromise) {
            clearSession()
          }
        }
        if (!resumeAlignPromise) {
          aligningResume.value = false
          loading.value = false
        }
        detail.value = null
        toast(e.message, 'error')
        void router.replace(resumeAlignPromise ? '/' : `/comic/${reqSource}/${reqSourceId}`)
        return
      }

      // 若已有匹配当前作品的缓存内容在正常渲染，后台静默保活，绝不中断正在进行的阅读会话
      if (
        !resumeAlignPromise &&
        detail.value &&
        detail.value.meta.source === reqSource &&
        detail.value.meta.source_id === reqSourceId
      ) {
        aligningResume.value = false
        if (import.meta.env.DEV) {
          console.debug('[useReaderData] SWR refresh bypassed with active session cache:', e)
        }
        return
      }

      // 离线容错降级：优先命中本地 IndexedDB 完整离线详情；仅单话作品允许回退到书架概要占位（多话占位无真实章节页码）
      const offlineDetail = await store.getOrFetchOfflineDetail(reqSource, reqSourceId, reqUserId)
      if (controller.signal.aborted || epoch !== sessionEpoch) return

      const summary = store.byId(reqSource, reqSourceId)
      const canUseSummaryPlaceholder = Boolean(
        summary && !(summary.chapter_titles && summary.chapter_titles.length > 1),
      )
      const fallback =
        (resumeAlignPromise && cached ? cached : null) ||
        offlineDetail ||
        (canUseSummaryPlaceholder && summary ? createPlaceholderDetail(summary) : null)

      if (fallback) {
        await finishReaderLoad(fallback, controller.signal, epoch, alignedPage)
        return
      }

      if (!resumeAlignPromise) {
        aligningResume.value = false
        loading.value = false
      }
      toast(e instanceof Error ? e.message : String(e), 'error')
      void router.replace(resumeAlignPromise ? '/' : `/comic/${reqSource}/${reqSourceId}`)
    } finally {
      if (readerAbortController === controller) {
        readerAbortController = null
      }
    }
  }

  onMounted(() => {
    void loadDetail()
  })

  // 防御性监听：若在同路由组件复用状态下切换了漫画源或漫画 ID，主动拉取新详情
  watch(
    () => `${source.value}/${sourceId.value}`,
    (newKey, oldKey) => {
      if (newKey && oldKey && newKey !== oldKey) {
        void loadDetail()
      }
    },
  )

  onBeforeUnmount(() => {
    stopSessionReset()
    stopAuthSuccess()
    pendingReauthReload = false
    if (readerAbortController) {
      readerAbortController.abort()
      readerAbortController = null
    }
  })

  return {
    detail,
    loading,
    aligningResume,
    loadingVariant,
    source,
    sourceId,
    scopeId,
    backTarget,
    backToDetail,
    lastRead,
    loadDetail,
  }
}
