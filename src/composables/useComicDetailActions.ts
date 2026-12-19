/**
 * @file useComicDetailActions.ts
 * @description 漫画详情页核心操作与编排（元数据刷新、漫画移除、阅读直达、返回书架与滚动位置恢复）。
 *
 * 领域概念（GLOSSARY.md）：
 * 漫画详情页（Comic Detail View）
 * 承载单本漫画的作品概览、章节目录切片、画页重订与元数据维护。
 */

import { computed, nextTick, onBeforeUnmount, ref, triggerRef, watch, type Ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter } from 'vue-router'
import { useLibraryStore } from '@/stores/library'
import { useToast } from '@/composables/useToast'
import { MODAL_LOAD_ERROR_MESSAGE, useModalMountLatch } from '@/composables/useLazyModal'
import { useCoverTransition } from '@/composables/useCoverTransition'
import { useHierarchicalNavigation } from '@/composables/useHierarchicalNavigation'
import { useLazyWebMCP } from '@/composables/useLazyWebMCP'
import { useAuth } from '@/composables/useAuth'
import { useSystemEvents } from '@/composables/useSystemEvents'
import { api, onSessionReset } from '@/api/client'
import {
  getDetailScrollPosition,
  setDetailScrollPosition,
} from '@/composables/useChapterNavigation'
import { isCopymangaComic } from '@/utils/is'
import type { Chapter, ComicDetail, ComicGroupSummary, ComicSource } from '@/types'

const UNKNOWN_REMOTE_DATE = '0'

export type DetailModalKey = 'edit' | 'append' | 'replace' | 'groups' | 'directPass'

let favoriteSessionEpoch = 0
const pendingFavoriteToggles = new Set<string>()

const stopFavoriteSessionReset = onSessionReset(() => {
  favoriteSessionEpoch += 1
  pendingFavoriteToggles.clear()
})
if (import.meta.hot) {
  import.meta.hot.dispose(stopFavoriteSessionReset)
}

/**
 * 乐观切换作品收藏状态：同步更新详情引用与书架 Store，接口失败时完整回滚，
 * 成功时通过 `BroadcastChannel` 通知同源其他标签页原地对齐。
 * 并发防重入与 sessionEpoch 护栏防止快速连点乱序及跨会话回滚污染。
 */
export async function toggleComicFavorite(params: {
  source: string
  sourceId: string
  detail: Ref<ComicDetail | null>
  userId?: string
}): Promise<void> {
  const current = params.detail.value
  if (!current) return
  const key = `${params.source}/${params.sourceId}`
  if (pendingFavoriteToggles.has(key)) return

  const epoch = favoriteSessionEpoch
  pendingFavoriteToggles.add(key)
  const store = useLibraryStore()
  const { broadcastLocalChange } = useSystemEvents()
  const prevFav = current.meta.favorite
  const nextFav = !prevFav
  current.meta.favorite = nextFav
  triggerRef(params.detail)
  store.setFavoriteLocal(params.source, params.sourceId, nextFav, params.userId)
  try {
    await api.setFavorite(params.source, params.sourceId, nextFav)
    if (epoch !== favoriteSessionEpoch) return
    broadcastLocalChange({
      action: 'favorite_changed',
      source: params.source,
      source_id: params.sourceId,
      favorite: nextFav,
      timestamp: Date.now(),
    })
  } catch (err) {
    if (epoch === favoriteSessionEpoch) {
      if (params.detail.value === current) {
        current.meta.favorite = prevFav
        triggerRef(params.detail)
      }
      store.setFavoriteLocal(params.source, params.sourceId, prevFav, params.userId)
    }
    throw err
  } finally {
    if (epoch === favoriteSessionEpoch) {
      pendingFavoriteToggles.delete(key)
    }
  }
}

export interface UseComicDetailActionsOptions {
  /** 渠道来源标识 */
  source: Ref<ComicSource>
  /** 漫画车号 ID */
  sourceId: Ref<string>
  /** 漫画详情数据引用 */
  detail: Ref<ComicDetail | null>
  /** 章节列表 */
  chapters: Ref<Chapter[]>
  /** 阅读进度全局页码 */
  lastReadPage: Ref<number>
  /** 全局页码到所属章节映射函数 */
  chapterForPage: (page: number) => string | null | undefined
  /** 重新加载详情回调 */
  load: (silent?: boolean, forceNetwork?: boolean) => Promise<void>
  /** 上次阅读页码引用（可选，用于声明式 WebMCP 交互） */
  lastRead?: Ref<number>
  /** 全部缓存回调（可选，用于声明式 WebMCP 交互） */
  cacheAll?: () => Promise<void>
  /** 单章缓存回调（可选，用于声明式 WebMCP 交互） */
  cacheChapter?: (chapterId: string) => Promise<void>
  /** 当前详情是否处于占位态（用于双帧抑制骨架切换入场弹跳） */
  isPlaceholder?: Ref<boolean>
}

export function useComicDetailActions(options: UseComicDetailActionsOptions) {
  const { source, sourceId, detail, chapters, lastReadPage, chapterForPage, load } = options
  const router = useRouter()
  const store = useLibraryStore()
  const { toast } = useToast()
  const { setActiveCover } = useCoverTransition()
  const { goUpFromDetail } = useHierarchicalNavigation()

  const { isDirectPass, userId } = useAuth()

  if (options.lastRead) {
    const lastReadRef = options.lastRead
    useLazyWebMCP(
      () => import('@/composables/useComicDetailWebMCP'),
      ({ useComicDetailWebMCP }) =>
        useComicDetailWebMCP({
          source,
          sourceId,
          detail,
          chapters,
          lastRead: lastReadRef,
          router,
          cacheAll: options.cacheAll,
          cacheChapter: options.cacheChapter,
          toggleFavorite: () =>
            toggleComicFavorite({
              source: source.value,
              sourceId: sourceId.value,
              detail,
              userId: userId.value,
            }),
        }),
    )
  }

  // 弹窗状态与按需单向挂载闩（首次打开才加载对应异步弹窗，随后保活维持关闭过渡与焦点归还）
  const editOpen = ref(false)
  const appendOpen = ref(false)
  const replaceOpen = ref(false)
  const groupsOpen = ref(false)
  const directPassOpen = ref(false)
  const refreshing = ref(false)

  const modalOpenRefs: Record<DetailModalKey, Ref<boolean>> = {
    edit: editOpen,
    append: appendOpen,
    replace: replaceOpen,
    groups: groupsOpen,
    directPass: directPassOpen,
  }
  const { mounted: mountedModals, reset: resetMountedModal } = useModalMountLatch(modalOpenRefs)

  function onModalLoadError(key: DetailModalKey) {
    resetMountedModal(key)
    toast(MODAL_LOAD_ERROR_MESSAGE, 'error')
  }

  // 占位骨架切换至真实目录期间双帧抑制 @starting-style 入场弹跳；切书或卸载时清理挂起帧回调防误触
  const placeholderRef = options.isPlaceholder ?? ref(false)
  const suppressIndexEntry = ref(placeholderRef.value)
  let entryRafOuter: number | null = null
  let entryRafInner: number | null = null

  function cancelPendingEntryRaf() {
    if (typeof cancelAnimationFrame !== 'function') return
    if (entryRafOuter !== null) {
      cancelAnimationFrame(entryRafOuter)
      entryRafOuter = null
    }
    if (entryRafInner !== null) {
      cancelAnimationFrame(entryRafInner)
      entryRafInner = null
    }
  }

  watch(placeholderRef, (placeholder, prev) => {
    cancelPendingEntryRaf()
    if (placeholder) {
      suppressIndexEntry.value = true
    } else if (prev) {
      if (typeof requestAnimationFrame === 'function') {
        entryRafOuter = requestAnimationFrame(() => {
          entryRafOuter = null
          entryRafInner = requestAnimationFrame(() => {
            entryRafInner = null
            if (!placeholderRef.value) {
              suppressIndexEntry.value = false
            }
          })
        })
      } else {
        suppressIndexEntry.value = false
      }
    }
  })

  onBeforeUnmount(() => {
    cancelPendingEntryRaf()
  })

  const availableGroups = computed<ComicGroupSummary[]>(() => {
    const raw = detail.value?.meta?.raw
    return (
      raw && Array.isArray(raw.available_groups) ? raw.available_groups : []
    ) as ComicGroupSummary[]
  })

  const selectedGroups = computed<string[]>(() => {
    const raw = detail.value?.meta?.raw
    return (raw && Array.isArray(raw.selected_groups) ? raw.selected_groups : []) as string[]
  })

  const hasMultipleGroups = computed(
    () => isCopymangaComic(source.value) && availableGroups.value.length > 1,
  )

  function restoreScrollPosition() {
    const key = `${source.value}/${sourceId.value}`
    const saved = getDetailScrollPosition(key)
    if (saved !== undefined && saved > 0) {
      void nextTick(() => {
        window.scrollTo({ top: saved, behavior: 'instant' })
      })
    }
  }

  onBeforeRouteLeave((to) => {
    if (to.name === 'comic-chapter' || to.name === 'reader') {
      setDetailScrollPosition(`${source.value}/${sourceId.value}`, window.scrollY)
    }
  })

  onBeforeRouteUpdate((to, from) => {
    if (to.params.source !== from.params.source || to.params.sourceId !== from.params.sourceId) {
      setDetailScrollPosition(
        `${String(from.params.source ?? '')}/${String(from.params.sourceId ?? '')}`,
        window.scrollY,
      )
    }
  })

  watch([source, sourceId], () => {
    restoreScrollPosition()
  })

  async function removeComic() {
    if (!detail.value) return
    try {
      await store.remove(source.value, sourceId.value)
      toast('已从纸间移除')
      void router.replace({ name: 'library' })
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  function normalizeDate(d?: string): string {
    return d && d !== UNKNOWN_REMOTE_DATE ? d : ''
  }

  async function refreshMetadata() {
    if (refreshing.value) return
    refreshing.value = true
    try {
      const prevPageCount = detail.value?.meta.page_count ?? 0
      const prevChapterCount = chapters.value?.length ?? 0
      const prevPubDate = normalizeDate(detail.value?.meta.published_at)
      const prevUpdDate = normalizeDate(detail.value?.meta.updated_at)
      const result = await store.importComic({
        id: sourceId.value,
        source: source.value,
        prefetch_covers: 4,
        refresh: true,
      })
      await load(true, true)
      const nextPageCount = result.meta.page_count ?? 0
      const nextChapterCount = result.meta.chapters?.length ?? 0
      const nextPubDate = normalizeDate(result.meta.published_at)
      const nextUpdDate = normalizeDate(result.meta.updated_at)
      if (nextPageCount > prevPageCount || nextChapterCount > prevChapterCount) {
        const newChaps = nextChapterCount - prevChapterCount
        const newPages = nextPageCount - prevPageCount
        if (newChaps > 0) {
          toast(`已增量更新：新增 ${newChaps} 话（共 ${newPages} 页），旧存档已保留`)
        } else {
          toast(`已增量更新：新增 ${newPages} 页，旧存档已保留`)
        }
      } else if (
        (nextPubDate && nextPubDate !== prevPubDate) ||
        (nextUpdDate && nextUpdDate !== prevUpdDate)
      ) {
        toast('资料已刷新，已同步最新日期与版本')
      } else {
        toast('资料已刷新，当前已是最新版本')
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      refreshing.value = false
    }
  }

  function goBack() {
    if (isDirectPass.value) {
      toast('单本专属阅览：当前处于沙箱阅读模式，已保持在本作品', 'info')
      return
    }
    setActiveCover(source.value, sourceId.value)
    goUpFromDetail(source.value, sourceId.value)
  }

  function startReading(page = lastReadPage.value || 1) {
    const chapterId = chapterForPage(page)
    void router.push({
      name: 'reader',
      params: { source: source.value, sourceId: sourceId.value, page },
      query: chapterId ? { chapter: chapterId } : {},
    })
  }

  return {
    refreshing,
    editOpen,
    appendOpen,
    replaceOpen,
    groupsOpen,
    directPassOpen,
    mountedModals,
    suppressIndexEntry,
    onModalLoadError,
    hasMultipleGroups,
    availableGroups,
    selectedGroups,
    restoreScrollPosition,
    removeComic,
    refreshMetadata,
    goBack,
    startReading,
  }
}
