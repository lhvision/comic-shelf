/**
 * @file useChapterCache.ts
 * @description 漫画全书与分话后台缓存轮询与进度状态编排 Composable
 *
 * 核心职责：
 * 1. 任务驱动轮询：基于 useIntervalFn（1000ms）在后台任务运行期间自适应轮询进度；
 * 2. 页码状态就地标记：根据服务端返回的 job.prefetched 与 chapterProgress，精准就地更新 meta.pages 状态；
 * 3. 任务生命周期对齐：在缓存启动时通过 beginTask 注册，完成或异常时通过 endTask 注销，配合系统事件流自适应起停；
 * 4. 跨视图逻辑统一：收敛 ComicDetailView 与 ChapterView 中重复的进度轮询与状态机，降低视图胶水代码量。
 */

import { ref, triggerRef, watch, type Ref } from 'vue'
import { useIntervalFn, tryOnScopeDispose } from '@vueuse/core'
import { api, onSessionReset } from '@/api/client'
import { useToast } from '@/composables/useToast'
import { useLibraryStore } from '@/stores/library'
import { useSystemEvents, getTaskId } from '@/composables/useSystemEvents'
import type { CacheJob, Chapter, ComicDetail } from '@/types'

export interface UseChapterCacheOptions {
  /** 漫画来源标识（如 'jm', 'local'） */
  source: Ref<string>
  /** 漫画来源内部 ID */
  sourceId: Ref<string>
  /** 当前漫画详情引用 */
  detail: Ref<ComicDetail | null>
  /** 章节列表引用 */
  chapters: Ref<Chapter[]>
  /** 当前激活的章节 ID（仅章节子路由视图使用） */
  activeChapterId?: Ref<string | undefined | null>
  /** 缓存任务完成时静默对齐数据的回调函数 */
  onRefresh?: () => Promise<void> | void
}

export function useChapterCache(options: UseChapterCacheOptions) {
  const { source, sourceId, detail, chapters, activeChapterId, onRefresh } = options
  const { toast } = useToast()
  const store = useLibraryStore()
  const { beginTask, endTask } = useSystemEvents()

  const caching = ref(false)
  const runningChapterId = ref<string | null>(null)

  let pollAbortController: AbortController | null = null
  let pendingTriggerScheduled = false
  let sessionEpoch = 0
  let disposed = false
  /** 当前仍处于提交在途（POST /cache 或 /chapters/:id/cache 尚未返回）的请求令牌，防止陈旧 job 快照抢先覆写 caching=false */
  let pendingSubmitToken = 0
  let submitSeq = 0

  /** 将同帧内批量涌入的缩略图 @load 事件合并为单次 shallowRef 通知，避免 O(N²) 计算风暴 */
  function scheduleDetailTrigger(): void {
    if (pendingTriggerScheduled) return
    pendingTriggerScheduled = true
    queueMicrotask(() => {
      pendingTriggerScheduled = false
      triggerRef(detail)
    })
  }

  /**
   * 遍历指定章节对应的画页集合：优先按全书拍平下标 O(chapter.page_count) 切片直访，
   * 仅在稀疏测试数组或页号不连续时回退全表扫描。
   */
  function forEachChapterPage(
    pages: NonNullable<ComicDetail['meta']['pages']>,
    chapter: Chapter,
    visitor: (page: NonNullable<ComicDetail['meta']['pages']>[number]) => void,
  ): void {
    const startIdx = chapter.start - 1
    const endIdx = startIdx + chapter.page_count
    const isDenseSlice =
      startIdx >= 0 &&
      endIdx <= pages.length &&
      pages[startIdx]?.index === chapter.start &&
      pages[endIdx - 1]?.index === chapter.start + chapter.page_count - 1

    if (isDenseSlice) {
      for (let i = startIdx; i < endIdx; i++) {
        const p = pages[i]
        if (p) visitor(p)
      }
      return
    }
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i]
      if (p && p.chapter === chapter.id) visitor(p)
    }
  }

  /**
   * 精准就地标记已完成的页码状态
   */
  function markPagesCached(
    job: { running: boolean; chapter_id?: string | null; prefetched: number },
    isComplete = false,
    targetChapterId?: string | null,
  ): void {
    if (!detail.value?.meta?.pages) return
    const pages = detail.value.meta.pages
    let mutated = false

    if (job.chapter_id) {
      const ch = chapters.value.find((c) => c.id === job.chapter_id)
      if (ch) {
        const maxPage = ch.start + job.prefetched - 1
        forEachChapterPage(pages, ch, (p) => {
          if (!p.cached && (!job.running || p.index <= maxPage)) {
            p.cached = true
            mutated = true
          }
        })
      }
    } else if (isComplete) {
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i]
        if (p && !p.cached) {
          p.cached = true
          mutated = true
        }
      }
    } else if (job.running && !job.chapter_id) {
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i]
        if (p && p.index <= job.prefetched && !p.cached) {
          p.cached = true
          mutated = true
        }
      }
    }

    if (targetChapterId && isComplete) {
      const targetCh = chapters.value.find((c) => c.id === targetChapterId)
      if (targetCh) {
        forEachChapterPage(pages, targetCh, (p) => {
          if (!p.cached) {
            p.cached = true
            mutated = true
          }
        })
      } else {
        for (let i = 0; i < pages.length; i++) {
          const p = pages[i]
          if (p && p.chapter === targetChapterId && !p.cached) {
            p.cached = true
            mutated = true
          }
        }
      }
    }

    if (mutated) {
      triggerRef(detail)
    }
  }

  const { pause: pauseInterval, resume: resumeProgressPolling } = useIntervalFn(
    async () => {
      if (pollAbortController) return
      const epoch = sessionEpoch
      const reqSource = source.value
      const reqSourceId = sourceId.value
      const currentChapterId = activeChapterId?.value
      const controller = new AbortController()
      pollAbortController = controller
      try {
        const [progress, job] = await Promise.all([
          currentChapterId
            ? api.chapterCacheProgress(reqSource, reqSourceId, currentChapterId, {
                signal: controller.signal,
              })
            : api.cacheProgress(reqSource, reqSourceId, { signal: controller.signal }),
          api.cacheJob(reqSource, reqSourceId, { signal: controller.signal }),
        ])

        if (
          disposed ||
          epoch !== sessionEpoch ||
          controller.signal.aborted ||
          pendingSubmitToken !== 0
        )
          return

        const isSameComic = source.value === reqSource && sourceId.value === reqSourceId
        const isSameChapter = !currentChapterId || activeChapterId?.value === currentChapterId
        const isFinished = currentChapterId
          ? !job.running || (job.chapter_id === currentChapterId && progress.complete)
          : !job.running || progress.complete

        if (isFinished) {
          endTask(getTaskId.cache(reqSource, reqSourceId))
          if (job.chapter_id) {
            endTask(getTaskId.chapter(reqSource, reqSourceId, job.chapter_id))
          }
          if (currentChapterId) {
            endTask(getTaskId.chapter(reqSource, reqSourceId, currentChapterId))
          }
        }

        if (!isSameComic || !isSameChapter) return

        const wasCaching = caching.value
        caching.value = job.running
        runningChapterId.value = job.chapter_id ?? null

        if (detail.value) {
          if (!currentChapterId) {
            detail.value.cached_pages = Math.max(detail.value.cached_pages, progress.cached)
            detail.value.cache_complete = progress.complete
            triggerRef(detail)
            const existingSummary = store.byId?.(reqSource, reqSourceId)
            store.setCachedPagesLocal?.(
              reqSource,
              reqSourceId,
              Math.max(existingSummary?.cached_pages ?? 0, progress.cached),
            )
          }
          markPagesCached(job, progress.complete, currentChapterId)
        }

        if (isFinished) {
          caching.value = false
          runningChapterId.value = null
          pauseInterval()
          if (wasCaching) {
            if (progress.complete) {
              toast(
                currentChapterId ? '本话已全部存档' : `已全部存档（共 ${progress.total} 页）`,
                'info',
              )
            } else if (!currentChapterId) {
              toast(
                `已完成当前批次（已存档 ${progress.cached}/${progress.total} 页），可再次点击“存档全部”继续下一批`,
                'info',
              )
            } else if (job.warnings && job.warnings.length > 0) {
              toast(`有 ${job.warnings.length} 页下载中断，点击重试`, 'info')
            }
          }
          if (onRefresh) {
            void onRefresh()
          }
        }
      } catch {
        /* transient network error or abort; let retry or main caller handle */
      } finally {
        if (pollAbortController === controller) {
          pollAbortController = null
        }
      }
    },
    1000,
    { immediate: false },
  )

  function pauseProgressPolling(): void {
    pauseInterval()
    if (pollAbortController) {
      pollAbortController.abort()
      pollAbortController = null
    }
  }

  function resetLocalCacheState(): void {
    pendingSubmitToken = 0
    pauseProgressPolling()
    caching.value = false
    runningChapterId.value = null
  }

  // 跨作品切换时立即暂停旧轮询并释放本地缓存互斥锁，防止新作品按钮永久锁死
  watch([source, sourceId], resetLocalCacheState)

  const stopSessionReset = onSessionReset(() => {
    sessionEpoch += 1
    resetLocalCacheState()
  })

  function startProgressPolling(): void {
    pauseProgressPolling()
    if (disposed) return
    resumeProgressPolling()
  }

  /**
   * 同步服务端返回的最新 cacheJob 状态并自适应开启/暂停轮询
   */
  function syncJobState(job: CacheJob): void {
    // 存档启动请求在途或作用域已卸载期间忽略陈旧快照
    if (disposed || pendingSubmitToken !== 0) return
    caching.value = job.running
    runningChapterId.value = job.chapter_id ?? null
    if (job.running) {
      beginTask(
        job.chapter_id
          ? getTaskId.chapter(source.value, sourceId.value, job.chapter_id)
          : getTaskId.cache(source.value, sourceId.value),
      )
      startProgressPolling()
    } else {
      pauseProgressPolling()
    }
  }

  /**
   * 触发全本缓存后台任务
   */
  async function cacheAll(): Promise<void> {
    if (disposed || !detail.value || caching.value) return
    const epoch = sessionEpoch
    const reqSource = source.value
    const reqSourceId = sourceId.value
    const submitToken = ++submitSeq
    pendingSubmitToken = submitToken
    pauseProgressPolling()
    caching.value = true
    runningChapterId.value = null
    const taskId = getTaskId.cache(reqSource, reqSourceId)
    try {
      const progress = await api.cacheAll(reqSource, reqSourceId)
      if (pendingSubmitToken === submitToken) {
        pendingSubmitToken = 0
      }
      if (epoch !== sessionEpoch) return
      const existingSummary = store.byId?.(reqSource, reqSourceId)
      store.setCachedPagesLocal?.(
        reqSource,
        reqSourceId,
        Math.max(existingSummary?.cached_pages ?? 0, progress.cached),
      )

      const isSameComic = !disposed && source.value === reqSource && sourceId.value === reqSourceId
      if (!isSameComic || !detail.value) {
        if (progress.complete) {
          endTask(taskId)
          void store.load(true)
        } else {
          beginTask(taskId)
        }
        if (isSameComic) {
          pauseProgressPolling()
          caching.value = false
          runningChapterId.value = null
        }
        return
      }

      detail.value.cached_pages = progress.cached
      detail.value.cache_complete = progress.complete
      if (progress.complete && detail.value.meta?.pages) {
        for (const p of detail.value.meta.pages) {
          p.cached = true
        }
      }
      triggerRef(detail)
      toast(progress.complete ? '已全部存档' : '后台存档进行中，进度会自动更新', 'info')
      if (progress.complete) {
        endTask(taskId)
        pauseProgressPolling()
        caching.value = false
        runningChapterId.value = null
        void store.load(true)
        if (onRefresh) {
          void onRefresh()
        }
      } else {
        caching.value = true
        runningChapterId.value = null
        beginTask(taskId)
        startProgressPolling()
      }
    } catch (e) {
      if (pendingSubmitToken === submitToken) {
        pendingSubmitToken = 0
      }
      if (epoch !== sessionEpoch) return
      endTask(taskId)
      if (!disposed && source.value === reqSource && sourceId.value === reqSourceId) {
        pauseProgressPolling()
        caching.value = false
        runningChapterId.value = null
        toast(e instanceof Error ? e.message : String(e), 'error')
      }
    }
  }

  /**
   * 触发单章节缓存后台任务
   */
  async function cacheChapter(chapterId: string): Promise<void> {
    if (disposed || !detail.value || caching.value) return
    const epoch = sessionEpoch
    const reqSource = source.value
    const reqSourceId = sourceId.value
    const submitToken = ++submitSeq
    pendingSubmitToken = submitToken
    pauseProgressPolling()
    caching.value = true
    runningChapterId.value = chapterId
    const taskId = getTaskId.chapter(reqSource, reqSourceId, chapterId)
    try {
      const progress = await api.cacheChapter(reqSource, reqSourceId, chapterId)
      if (pendingSubmitToken === submitToken) {
        pendingSubmitToken = 0
      }
      if (epoch !== sessionEpoch) return
      const isSameComic = !disposed && source.value === reqSource && sourceId.value === reqSourceId
      if (!isSameComic || !detail.value) {
        if (progress.complete) {
          endTask(taskId)
        } else {
          beginTask(taskId)
        }
        if (isSameComic) {
          pauseProgressPolling()
          caching.value = false
          runningChapterId.value = null
        }
        return
      }

      const ch = chapters.value.find((c) => c.id === chapterId)
      if (ch && detail.value.meta?.pages && progress.complete) {
        forEachChapterPage(detail.value.meta.pages, ch, (p) => {
          p.cached = true
        })
        triggerRef(detail)
      }
      const label = ch?.title || (ch?.index !== undefined ? `第 ${ch.index} 話` : '章节')
      toast(
        progress.complete ? `「${label}」已存档完毕` : `已开始存档「${label}」，进度会自动更新`,
        'info',
      )
      if (progress.complete) {
        endTask(taskId)
        pauseProgressPolling()
        caching.value = false
        runningChapterId.value = null
        if (onRefresh) {
          void onRefresh()
        }
      } else {
        caching.value = true
        runningChapterId.value = chapterId
        beginTask(taskId)
        startProgressPolling()
      }
    } catch (e) {
      if (pendingSubmitToken === submitToken) {
        pendingSubmitToken = 0
      }
      if (epoch !== sessionEpoch) return
      endTask(taskId)
      if (!disposed && source.value === reqSource && sourceId.value === reqSourceId) {
        pauseProgressPolling()
        caching.value = false
        runningChapterId.value = null
        toast(e instanceof Error ? e.message : String(e), 'error')
      }
    }
  }

  /**
   * 单页缓存状态的原地标记回调，供 PageList / VirtualGrid @page-cached 统一消费。
   * 采用下标 O(1) 直访 + O(1) 计数累加 + 微任务合并 triggerRef，根治 7000 页漫画缩略图加载时的 O(N²) 卡顿。
   */
  function onPageCached(pageIndex: number): void {
    const pages = detail.value?.meta?.pages
    if (!pages || !detail.value) return
    const direct = pages[pageIndex - 1]
    const page =
      direct && direct.index === pageIndex ? direct : pages.find((p) => p.index === pageIndex)
    if (page && !page.cached) {
      page.cached = true
      detail.value.cached_pages = Math.min(
        detail.value.meta.page_count,
        detail.value.cached_pages + 1,
      )
      detail.value.cache_complete = detail.value.cached_pages >= detail.value.meta.page_count
      scheduleDetailTrigger()
    }
  }

  tryOnScopeDispose(() => {
    disposed = true
    pendingSubmitToken = 0
    stopSessionReset()
    pauseProgressPolling()
  })

  return {
    caching,
    runningChapterId,
    startProgressPolling,
    pauseProgressPolling,
    syncJobState,
    cacheAll,
    cacheChapter,
    markPagesCached,
    onPageCached,
  }
}
