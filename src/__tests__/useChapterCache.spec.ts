import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { effectScope, ref } from 'vue'
import { useChapterCache } from '@/composables/useChapterCache'
import { useSystemEvents } from '@/composables/useSystemEvents'
import { api, notifySessionReset } from '@/api/client'
import type { CacheJob, Chapter, ComicDetail } from '@/types'

const mockToast = vi.fn<(msg: string, type?: string) => void>()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ toast: mockToast }),
}))

const setCachedPagesLocalMock = vi.fn<(s: string, id: string, n: number) => void>()
const byIdMock = vi.fn<(s: string, id: string) => { cached_pages: number } | undefined>()

vi.mock('@/stores/library', () => ({
  useLibraryStore: () => ({
    load: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    byId: byIdMock,
    setCachedPagesLocal: setCachedPagesLocalMock,
  }),
}))

describe('useChapterCache composable', () => {
  beforeEach(() => {
    mockToast.mockClear()
    setCachedPagesLocalMock.mockClear()
    byIdMock.mockReset()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    const { disconnect } = useSystemEvents()
    disconnect()
  })

  const mockChapters: Chapter[] = [
    { id: 'ch-1', index: 1, title: '第 1 话', page_count: 3, start: 1 },
    { id: 'ch-2', index: 2, title: '第 2 话', page_count: 3, start: 4 },
  ]

  function createMockDetail(): ComicDetail {
    return {
      cached_pages: 0,
      cache_complete: false,
      cover_paths: [],
      meta: {
        source: 'jm',
        source_id: '12345',
        display_id: 'JM12345',
        title: '测试漫画',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        description: '',
        uploader: null,
        published_at: '',
        updated_at: '',
        views: '0',
        likes: '0',
        comment_count: 0,
        favorite: false,
        cover_count: 1,
        source_url: '',
        imported_at: '',
        last_checked_at: '',
        raw: {},
        page_count: 6,
        chapters: mockChapters,
        pages: [
          { index: 1, chapter: 'ch-1', file: '01.jpg', ext: 'jpg', cached: false },
          { index: 2, chapter: 'ch-1', file: '02.jpg', ext: 'jpg', cached: false },
          { index: 3, chapter: 'ch-1', file: '03.jpg', ext: 'jpg', cached: false },
          { index: 4, chapter: 'ch-2', file: '04.jpg', ext: 'jpg', cached: false },
          { index: 5, chapter: 'ch-2', file: '05.jpg', ext: 'jpg', cached: false },
          { index: 6, chapter: 'ch-2', file: '06.jpg', ext: 'jpg', cached: false },
        ],
      },
    }
  }

  it('initializes with idle cache state', () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const detail = ref<ComicDetail | null>(createMockDetail())
    const chapters = ref<Chapter[]>(mockChapters)

    const { caching, runningChapterId } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
    })

    expect(caching.value).toBe(false)
    expect(runningChapterId.value).toBeNull()
  })

  it('syncs job state and registers active task when job is running', () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const detail = ref<ComicDetail | null>(createMockDetail())
    const chapters = ref<Chapter[]>(mockChapters)

    const { caching, runningChapterId, syncJobState } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
    })

    const job: CacheJob = {
      running: true,
      done: false,
      source: 'jm',
      source_id: '12345',
      chapter_id: 'ch-1',
      total: 3,
      prefetched: 1,
      warnings: [],
      error: '',
      started_at: 1000,
      finished_at: null,
    }
    syncJobState(job)

    expect(caching.value).toBe(true)
    expect(runningChapterId.value).toBe('ch-1')

    const { hasActiveTasks } = useSystemEvents()
    expect(hasActiveTasks.value).toBe(true)
  })

  it('marks pages correctly in memory', () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const detail = ref<ComicDetail | null>(createMockDetail())
    const chapters = ref<Chapter[]>(mockChapters)

    const { markPagesCached } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
    })

    // Prefetched 2 pages of chapter 1
    markPagesCached({ running: true, chapter_id: 'ch-1', prefetched: 2 })

    const pages = detail.value!.meta.pages
    expect(pages[0]?.cached).toBe(true)
    expect(pages[1]?.cached).toBe(true)
    expect(pages[2]?.cached).toBe(false)
    expect(pages[3]?.cached).toBe(false)

    // Complete chapter 1
    markPagesCached({ running: false, chapter_id: 'ch-1', prefetched: 3 }, true, 'ch-1')
    expect(pages[2]?.cached).toBe(true)
    expect(pages[3]?.cached).toBe(false)

    // Test onPageCached for a single page
    const { onPageCached } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
    })
    onPageCached(4)
    expect(pages[3]?.cached).toBe(true)
  })

  it('orchestrates cacheAll lifecycle successfully', async () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const detail = ref<ComicDetail | null>(createMockDetail())
    const chapters = ref<Chapter[]>(mockChapters)
    const onRefresh = vi.fn<() => void>()

    vi.spyOn(api, 'cacheAll').mockResolvedValueOnce({
      cached: 6,
      total: 6,
      complete: true,
    })

    const { cacheAll, caching } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
      onRefresh,
    })

    await cacheAll()

    expect(caching.value).toBe(false)
    expect(detail.value!.cache_complete).toBe(true)
    expect(detail.value!.cached_pages).toBe(6)
    expect(detail.value!.meta.pages.every((p) => p.cached)).toBe(true)
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('handles partial batch prefetch and maintains active polling when incomplete', async () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const detail = ref<ComicDetail | null>(createMockDetail())
    const chapters = ref<Chapter[]>(mockChapters)
    const onRefresh = vi.fn<() => void>()

    vi.spyOn(api, 'cacheAll').mockResolvedValueOnce({
      cached: 3,
      total: 6,
      complete: false,
    })

    const { cacheAll, caching } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
      onRefresh,
    })

    await cacheAll()

    expect(caching.value).toBe(true)
    expect(detail.value!.cache_complete).toBe(false)
    expect(detail.value!.cached_pages).toBe(3)
  })

  it('triggers batch prefetch completion toast when batch prefetch finishes with incomplete comic', async () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const detail = ref<ComicDetail | null>(createMockDetail())
    const chapters = ref<Chapter[]>(mockChapters)

    vi.spyOn(api, 'cacheAll').mockResolvedValueOnce({
      cached: 3,
      total: 6,
      complete: false,
    })

    vi.spyOn(api, 'cacheProgress').mockResolvedValueOnce({
      cached: 3,
      total: 6,
      complete: false,
    })
    vi.spyOn(api, 'cacheJob').mockResolvedValueOnce({
      source: 'jm',
      source_id: '12345',
      chapter_id: null,
      running: false,
      done: true,
      total: 6,
      prefetched: 3,
      warnings: [],
      error: '',
      started_at: 0,
      finished_at: 0,
    })

    const { cacheAll } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
    })

    await cacheAll()

    await vi.advanceTimersByTimeAsync(1100)

    expect(mockToast).toHaveBeenCalledWith(
      expect.stringContaining('已完成当前批次（已存档 3/6 页）'),
      'info',
    )
  })

  it('orchestrates cacheChapter lifecycle successfully', async () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const detail = ref<ComicDetail | null>(createMockDetail())
    const chapters = ref<Chapter[]>(mockChapters)
    const onRefresh = vi.fn<() => void>()

    vi.spyOn(api, 'cacheChapter').mockResolvedValueOnce({
      cached: 3,
      total: 3,
      complete: true,
    })

    const { cacheChapter, caching } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
      onRefresh,
    })

    await cacheChapter('ch-1')

    expect(caching.value).toBe(false)
    const pages = detail.value!.meta.pages
    expect(pages[0]?.cached).toBe(true)
    expect(pages[1]?.cached).toBe(true)
    expect(pages[2]?.cached).toBe(true)
    expect(pages[3]?.cached).toBe(false)
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('uses store.setCachedPagesLocal and does not corrupt new comic detail when switched mid-cacheAll', async () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const comicA = createMockDetail()
    const comicB = createMockDetail()
    comicB.meta.source_id = '99999'
    comicB.cached_pages = 0
    const detail = ref<ComicDetail | null>(comicA)
    const chapters = ref<Chapter[]>(mockChapters)

    const cacheDeferred = Promise.withResolvers<{
      cached: number
      total: number
      complete: boolean
    }>()
    vi.spyOn(api, 'cacheAll').mockReturnValueOnce(cacheDeferred.promise)

    const { cacheAll, caching, runningChapterId } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
    })

    const task = cacheAll()
    expect(caching.value).toBe(true)
    // Switch to comic B before comic A's cacheAll resolves -> caching lock must release immediately
    sourceId.value = '99999'
    detail.value = comicB
    await Promise.resolve()
    expect(caching.value).toBe(false)
    expect(runningChapterId.value).toBeNull()

    cacheDeferred.resolve({ cached: 6, total: 6, complete: true })
    await task

    // Updates store for captured comic A, never mutates comic B's detail, and keeps caching unlocked
    expect(setCachedPagesLocalMock).toHaveBeenCalledWith('jm', '12345', 6)
    expect(comicB.cached_pages).toBe(0)
    expect(comicB.cache_complete).toBe(false)
    expect(caching.value).toBe(false)
    expect(useSystemEvents().hasActiveTasks.value).toBe(false)
  })

  it('ignores stale chapter poll responses after activeChapterId switches and drops cacheAll on session reset', async () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const detail = ref<ComicDetail | null>(createMockDetail())
    const chapters = ref<Chapter[]>(mockChapters)
    const activeChapterId = ref<string | null>('ch-1')

    const progressDeferred = Promise.withResolvers<{
      cached: number
      total: number
      complete: boolean
    }>()
    vi.spyOn(api, 'chapterCacheProgress').mockReturnValueOnce(progressDeferred.promise)
    vi.spyOn(api, 'cacheJob').mockResolvedValueOnce({
      source: 'jm',
      source_id: '12345',
      chapter_id: 'ch-1',
      running: false,
      done: true,
      total: 3,
      prefetched: 3,
      warnings: [],
      error: '',
      started_at: 0,
      finished_at: 0,
    })

    const { startProgressPolling, caching, cacheAll } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
      activeChapterId,
    })

    caching.value = true
    startProgressPolling()
    await vi.advanceTimersByTimeAsync(1000)

    // User switches to ch-2 while ch-1's poll tick is still awaiting network
    activeChapterId.value = 'ch-2'
    progressDeferred.resolve({ cached: 3, total: 3, complete: true })
    await Promise.resolve()
    await Promise.resolve()

    // ch-1's completion toast must NOT fire on ch-2
    expect(mockToast).not.toHaveBeenCalled()

    // Session reset while cacheAll is in flight must reset caching and skip store mutation
    caching.value = false
    const allDeferred = Promise.withResolvers<{
      cached: number
      total: number
      complete: boolean
    }>()
    vi.spyOn(api, 'cacheAll').mockReturnValueOnce(allDeferred.promise)
    const task = cacheAll()
    expect(caching.value).toBe(true)

    notifySessionReset()
    expect(caching.value).toBe(false)

    setCachedPagesLocalMock.mockClear()
    allDeferred.resolve({ cached: 6, total: 6, complete: true })
    await task
    expect(setCachedPagesLocalMock).not.toHaveBeenCalled()
  })

  it('aborts in-flight poll AbortSignal on pauseProgressPolling and scope disposal', async () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const detail = ref<ComicDetail | null>(createMockDetail())
    const chapters = ref<Chapter[]>(mockChapters)

    // 1. pauseProgressPolling aborts in-flight poll requests
    const progressSignals: Array<AbortSignal | undefined> = []
    const jobSignals: Array<AbortSignal | undefined> = []
    const progressDeferred = Promise.withResolvers<{
      cached: number
      total: number
      complete: boolean
    }>()
    const jobDeferred = Promise.withResolvers<CacheJob>()

    vi.spyOn(api, 'cacheProgress').mockImplementationOnce((_s, _id, options) => {
      progressSignals.push(options?.signal)
      return progressDeferred.promise
    })
    vi.spyOn(api, 'cacheJob').mockImplementationOnce((_s, _id, options) => {
      jobSignals.push(options?.signal)
      return jobDeferred.promise
    })

    const { startProgressPolling, pauseProgressPolling, caching } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
    })

    caching.value = true
    startProgressPolling()
    await vi.advanceTimersByTimeAsync(1000)

    expect(progressSignals[0]).toBeInstanceOf(AbortSignal)
    expect(jobSignals[0]).toBeInstanceOf(AbortSignal)
    expect(progressSignals[0]?.aborted).toBe(false)
    expect(jobSignals[0]?.aborted).toBe(false)

    pauseProgressPolling()
    expect(progressSignals[0]?.aborted).toBe(true)
    expect(jobSignals[0]?.aborted).toBe(true)

    // Late resolution after abort must be ignored without firing completion toast
    progressDeferred.resolve({ cached: 6, total: 6, complete: true })
    jobDeferred.resolve({
      source: 'jm',
      source_id: '12345',
      chapter_id: null,
      running: false,
      done: true,
      total: 6,
      prefetched: 6,
      warnings: [],
      error: '',
      started_at: 0,
      finished_at: 0,
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(mockToast).not.toHaveBeenCalled()

    // 2. Scope disposal aborts in-flight poll requests automatically
    const scopeProgressDeferred = Promise.withResolvers<{
      cached: number
      total: number
      complete: boolean
    }>()
    const scopeJobDeferred = Promise.withResolvers<CacheJob>()
    vi.spyOn(api, 'cacheProgress').mockImplementationOnce((_s, _id, options) => {
      progressSignals.push(options?.signal)
      return scopeProgressDeferred.promise
    })
    vi.spyOn(api, 'cacheJob').mockImplementationOnce((_s, _id, options) => {
      jobSignals.push(options?.signal)
      return scopeJobDeferred.promise
    })

    const scope = effectScope()
    const scoped = scope.run(() =>
      useChapterCache({
        source,
        sourceId,
        detail,
        chapters,
      }),
    )!

    scoped.startProgressPolling()
    await vi.advanceTimersByTimeAsync(1000)
    expect(progressSignals[1]?.aborted).toBe(false)
    expect(jobSignals[1]?.aborted).toBe(false)

    scope.stop()
    expect(progressSignals[1]?.aborted).toBe(true)
    expect(jobSignals[1]?.aborted).toBe(true)
  })

  it('does not stall new polling ticks or break mutex when a previously aborted poll settles late', async () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const detail = ref<ComicDetail | null>(createMockDetail())
    const chapters = ref<Chapter[]>(mockChapters)

    const firstProgress = Promise.withResolvers<{
      cached: number
      total: number
      complete: boolean
    }>()
    const firstJob = Promise.withResolvers<CacheJob>()
    const secondProgress = Promise.withResolvers<{
      cached: number
      total: number
      complete: boolean
    }>()
    const secondJob = Promise.withResolvers<CacheJob>()

    const progressSpy = vi
      .spyOn(api, 'cacheProgress')
      .mockImplementationOnce(() => firstProgress.promise)
      .mockImplementationOnce(() => secondProgress.promise)
    const jobSpy = vi
      .spyOn(api, 'cacheJob')
      .mockImplementationOnce(() => firstJob.promise)
      .mockImplementationOnce(() => secondJob.promise)

    const { startProgressPolling, pauseProgressPolling } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
    })

    // First poll is in-flight
    startProgressPolling()
    await vi.advanceTimersByTimeAsync(1000)
    expect(progressSpy).toHaveBeenCalledTimes(1)

    // Pause + restart before first poll settles: second poll must still run on next tick
    pauseProgressPolling()
    startProgressPolling()
    await vi.advanceTimersByTimeAsync(1000)
    expect(progressSpy).toHaveBeenCalledTimes(2)
    expect(jobSpy).toHaveBeenCalledTimes(2)

    // Late settlement of the aborted first poll must NOT release the active second poll's mutex
    firstProgress.reject(new DOMException('Aborted', 'AbortError'))
    firstJob.reject(new DOMException('Aborted', 'AbortError'))
    await Promise.resolve()
    await Promise.resolve()

    await vi.advanceTimersByTimeAsync(1000)
    expect(progressSpy).toHaveBeenCalledTimes(2)

    // Once the second poll finishes, mutex is cleanly released
    secondProgress.resolve({ cached: 3, total: 6, complete: false })
    secondJob.resolve({
      source: 'jm',
      source_id: '12345',
      chapter_id: null,
      running: true,
      done: false,
      total: 6,
      prefetched: 3,
      warnings: [],
      error: '',
      started_at: 0,
      finished_at: 0,
    })
    await Promise.resolve()
    await Promise.resolve()
    pauseProgressPolling()
  })

  it('keeps caching=true and defers SSE task/polling until slow cacheAll settles, ignoring stale syncJobState', async () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const detail = ref<ComicDetail | null>(createMockDetail())
    const chapters = ref<Chapter[]>(mockChapters)

    const cacheDeferred = Promise.withResolvers<{
      cached: number
      total: number
      complete: boolean
    }>()
    vi.spyOn(api, 'cacheAll').mockReturnValueOnce(cacheDeferred.promise)
    const progressSpy = vi.spyOn(api, 'cacheProgress').mockResolvedValue({
      cached: 2,
      total: 6,
      complete: false,
    })
    const jobSpy = vi.spyOn(api, 'cacheJob').mockResolvedValue({
      source: 'jm',
      source_id: '12345',
      chapter_id: null,
      running: true,
      done: false,
      total: 6,
      prefetched: 2,
      warnings: [],
      error: '',
      started_at: 0,
      finished_at: null,
    })

    const { cacheAll, caching, syncJobState } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
    })

    const task = cacheAll()
    // 立即进入存档态，且在 POST /cache 完成前尚未提前拉起轮询或 SSE 活跃任务
    expect(caching.value).toBe(true)
    expect(useSystemEvents().hasActiveTasks.value).toBe(false)

    // 模拟首屏 load() 或 SSE reconcile 抢在后端 start_job() 前返回的陈旧 running=false 快照
    syncJobState({
      source: 'jm',
      source_id: '12345',
      chapter_id: null,
      running: false,
      done: true,
      total: 0,
      prefetched: 0,
      warnings: [],
      error: '',
      started_at: 0,
      finished_at: 0,
    })
    expect(caching.value).toBe(true)

    // 即使 POST /cache 磁盘核验耗时超过 1s，也不应提前触发轮询或误弹批次完成提示
    await vi.advanceTimersByTimeAsync(1500)
    expect(progressSpy).not.toHaveBeenCalled()
    expect(jobSpy).not.toHaveBeenCalled()
    expect(mockToast).not.toHaveBeenCalled()
    expect(caching.value).toBe(true)

    // POST /cache 返回 complete=false 后才登记任务并启动轮询，且保持 caching=true
    cacheDeferred.resolve({ cached: 1, total: 6, complete: false })
    await task
    expect(caching.value).toBe(true)
    expect(useSystemEvents().hasActiveTasks.value).toBe(true)

    await vi.advanceTimersByTimeAsync(1000)
    expect(progressSpy).toHaveBeenCalledTimes(1)
    expect(jobSpy).toHaveBeenCalledTimes(1)
    expect(caching.value).toBe(true)
  })

  it('guards cacheChapter against stale syncJobState while in-flight and starts polling after POST resolves', async () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const detail = ref<ComicDetail | null>(createMockDetail())
    const chapters = ref<Chapter[]>(mockChapters)

    const chapterDeferred = Promise.withResolvers<{
      cached: number
      total: number
      complete: boolean
    }>()
    vi.spyOn(api, 'cacheChapter').mockReturnValueOnce(chapterDeferred.promise)
    const progressSpy = vi.spyOn(api, 'cacheProgress').mockResolvedValue({
      cached: 1,
      total: 6,
      complete: false,
    })
    const jobSpy = vi.spyOn(api, 'cacheJob').mockResolvedValue({
      source: 'jm',
      source_id: '12345',
      chapter_id: 'ch-1',
      running: true,
      done: false,
      total: 3,
      prefetched: 1,
      warnings: [],
      error: '',
      started_at: 0,
      finished_at: null,
    })

    const { cacheChapter, caching, runningChapterId, syncJobState } = useChapterCache({
      source,
      sourceId,
      detail,
      chapters,
    })

    const task = cacheChapter('ch-1')
    expect(caching.value).toBe(true)
    expect(runningChapterId.value).toBe('ch-1')
    expect(useSystemEvents().hasActiveTasks.value).toBe(false)

    syncJobState({
      source: 'jm',
      source_id: '12345',
      chapter_id: null,
      running: false,
      done: true,
      total: 0,
      prefetched: 0,
      warnings: [],
      error: '',
      started_at: 0,
      finished_at: 0,
    })
    expect(caching.value).toBe(true)
    expect(runningChapterId.value).toBe('ch-1')

    await vi.advanceTimersByTimeAsync(1200)
    expect(progressSpy).not.toHaveBeenCalled()

    chapterDeferred.resolve({ cached: 0, total: 3, complete: false })
    await task
    expect(caching.value).toBe(true)
    expect(runningChapterId.value).toBe('ch-1')
    expect(useSystemEvents().hasActiveTasks.value).toBe(true)

    await vi.advanceTimersByTimeAsync(1000)
    expect(progressSpy).toHaveBeenCalledTimes(1)
    expect(jobSpy).toHaveBeenCalledTimes(1)
  })

  it('does not restart polling or fire toast when cacheAll settles after scope disposal', async () => {
    const source = ref('jm')
    const sourceId = ref('12345')
    const detail = ref<ComicDetail | null>(createMockDetail())
    const chapters = ref<Chapter[]>(mockChapters)

    const cacheDeferred = Promise.withResolvers<{
      cached: number
      total: number
      complete: boolean
    }>()
    vi.spyOn(api, 'cacheAll').mockReturnValueOnce(cacheDeferred.promise)
    const progressSpy = vi.spyOn(api, 'cacheProgress')
    const jobSpy = vi.spyOn(api, 'cacheJob')

    const scope = effectScope()
    const scoped = scope.run(() =>
      useChapterCache({
        source,
        sourceId,
        detail,
        chapters,
      }),
    )!

    const task = scoped.cacheAll()
    scope.stop()

    cacheDeferred.resolve({ cached: 1, total: 6, complete: false })
    await task

    await vi.advanceTimersByTimeAsync(2000)
    expect(progressSpy).not.toHaveBeenCalled()
    expect(jobSpy).not.toHaveBeenCalled()
    expect(mockToast).not.toHaveBeenCalled()
    expect(useSystemEvents().hasActiveTasks.value).toBe(true)
  })
})
