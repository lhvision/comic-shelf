import { describe, expect, it, vi } from 'vite-plus/test'
import { effectScope, ref } from 'vue'
import { api } from '@/api/client'
import { createLibraryLiveCache } from '@/stores/libraryLiveCache'
import type { LibraryQueryParams } from '@/types'

describe('createLibraryLiveCache', () => {
  it('tracks active cache jobs and resyncs items/facets when a job finishes', async () => {
    vi.spyOn(api, 'cacheJobs')
      .mockResolvedValueOnce([
        {
          source: 'jm',
          source_id: '100',
          running: true,
          done: false,
          prefetched: 5,
          total: 20,
          warnings: [],
          error: '',
          started_at: 1,
          finished_at: null,
        },
      ])
      .mockResolvedValueOnce([])
    vi.spyOn(api, 'cacheProgress').mockResolvedValue({
      cached: 8,
      total: 20,
      complete: false,
    })

    const loadItems = vi.fn<(silent?: boolean) => Promise<void>>().mockResolvedValue()
    const loadFacets = vi.fn<(source?: string) => Promise<void>>().mockResolvedValue()
    const clearImportMessage = vi.fn<() => void>()
    const beginTask = vi.fn<(taskId: string) => void>()
    const endTask = vi.fn<(taskId: string) => void>()
    const importMessage = ref('已启动后台存档')
    const scope = effectScope()

    try {
      const controller = scope.run(() =>
        createLibraryLiveCache({
          isOffline: ref(false),
          importMessage,
          currentParams: ref<LibraryQueryParams>({ source: 'jm' }),
          getSessionEpoch: () => 1,
          loadItems,
          loadFacets,
          byId: () => undefined,
          clearImportMessage,
          beginTask,
          endTask,
        }),
      )!

      await controller.refreshLiveCache()
      expect(controller.liveCache.value['jm/100']).toEqual({ running: true, cached: 8, total: 20 })
      expect(beginTask).toHaveBeenCalledTimes(1)
      expect(loadItems).not.toHaveBeenCalled()

      // 第二次轮询发现任务已完成：必须重同步书架条目与统计并清除提示
      await controller.refreshLiveCache()
      expect(loadItems).toHaveBeenCalledWith(true)
      expect(loadFacets).toHaveBeenCalledWith('jm')
      expect(clearImportMessage).toHaveBeenCalledTimes(1)
      expect(controller.liveCache.value).toEqual({})
      expect(endTask).toHaveBeenCalledTimes(1)
    } finally {
      scope.stop()
    }
  })

  it('pauses polling and ends task when cacheJobs fails transiently', async () => {
    vi.spyOn(api, 'cacheJobs').mockRejectedValueOnce(new Error('backend offline'))
    const endTask = vi.fn<(taskId: string) => void>()
    const scope = effectScope()

    try {
      const controller = scope.run(() =>
        createLibraryLiveCache({
          isOffline: ref(false),
          importMessage: ref(''),
          currentParams: ref<LibraryQueryParams>({}),
          getSessionEpoch: () => 1,
          loadItems: async () => {},
          loadFacets: async () => {},
          byId: () => undefined,
          clearImportMessage: () => {},
          beginTask: () => {},
          endTask,
        }),
      )!

      await controller.refreshLiveCache()
      expect(endTask).toHaveBeenCalledTimes(1)
    } finally {
      scope.stop()
    }
  })
})
