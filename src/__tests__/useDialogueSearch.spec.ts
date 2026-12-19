import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { effectScope, nextTick, ref } from 'vue'
import type { Router } from 'vue-router'
import { useDialogueSearch } from '@/composables/useDialogueSearch'
import { api, type RequestOptions } from '@/api/client'
import type { DialogueSearchResponse } from '@/types'

vi.mock('@/api/client', () => ({
  api: {
    searchDialogue:
      vi.fn<
        (
          q: string,
          source?: string,
          limit?: number,
          options?: RequestOptions,
        ) => Promise<DialogueSearchResponse>
      >(),
  },
}))

describe('useDialogueSearch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('initializes with default empty state', () => {
    const scope = effectScope()
    scope.run(() => {
      const { query, results, total, isSearching, error, isOpen, focusedIndex, hasResults } =
        useDialogueSearch()

      expect(query.value).toBe('')
      expect(results.value).toEqual([])
      expect(total.value).toBe(0)
      expect(isSearching.value).toBe(false)
      expect(error.value).toBe('')
      expect(isOpen.value).toBe(false)
      expect(focusedIndex.value).toBe(-1)
      expect(hasResults.value).toBe(false)
    })
    scope.stop()
  })

  it('executes search successfully and updates results and isOpen', async () => {
    const mockResponse: DialogueSearchResponse = {
      results: [
        {
          source: 'jm',
          source_id: '1059521',
          title: '老师请快看这个孩子',
          page_index: 3,
          bubble_id: 1,
          text: '老师请快看这个孩子',
          snippet: '...<mark>老师</mark>请快看这个孩子...',
          box: [0.1, 0.2, 0.3, 0.4],
          other_boxes: [],
          lang: 'zh',
          cover: '/covers/jm/1059521.jpg',
          rank_score: 1,
        },
      ],
      total: 1,
    }

    vi.mocked(api.searchDialogue).mockResolvedValueOnce(mockResponse)

    const scope = effectScope()
    await scope.run(async () => {
      const source = ref('jm')
      const { executeSearch, results, total, isSearching, isOpen, hasResults } = useDialogueSearch({
        source,
      })

      const searchPromise = executeSearch('老师')
      expect(isSearching.value).toBe(true)

      await searchPromise

      expect(isSearching.value).toBe(false)
      expect(results.value.length).toBe(1)
      expect(results.value[0]?.title).toBe('老师请快看这个孩子')
      expect(total.value).toBe(1)
      expect(isOpen.value).toBe(true)
      expect(hasResults.value).toBe(true)
      expect(api.searchDialogue).toHaveBeenCalledWith('老师', 'jm', 20, expect.any(Object))
    })
    scope.stop()
  })

  it('handles search failure gracefully', async () => {
    vi.mocked(api.searchDialogue).mockRejectedValueOnce(new Error('网络请求异常'))

    const scope = effectScope()
    await scope.run(async () => {
      const { executeSearch, results, error, isSearching } = useDialogueSearch()

      await executeSearch('出错测试')

      expect(isSearching.value).toBe(false)
      expect(results.value).toEqual([])
      expect(error.value).toBe('网络请求异常')
    })
    scope.stop()
  })

  it('supports keyboard navigation (next/prev) and wrapping', () => {
    const scope = effectScope()
    scope.run(() => {
      const { results, focusedIndex, navigateNext, navigatePrev } = useDialogueSearch()

      const page = { box: [0, 0, 0, 0], other_boxes: [], rank_score: 1 }
      results.value = [
        { ...page, source: 'jm', source_id: '1', title: 'A', page_index: 1, text: 'A' },
        { ...page, source: 'jm', source_id: '2', title: 'B', page_index: 2, text: 'B' },
        { ...page, source: 'jm', source_id: '3', title: 'C', page_index: 3, text: 'C' },
      ]

      expect(focusedIndex.value).toBe(-1)
      navigateNext()
      expect(focusedIndex.value).toBe(0)
      navigateNext()
      expect(focusedIndex.value).toBe(1)
      navigateNext()
      expect(focusedIndex.value).toBe(2)
      navigateNext()
      expect(focusedIndex.value).toBe(0) // wrap around

      navigatePrev()
      expect(focusedIndex.value).toBe(2) // wrap backward
      navigatePrev()
      expect(focusedIndex.value).toBe(1)
    })
    scope.stop()
  })

  it('navigates to reader with formatted bubble_box and text query parameters', () => {
    const scope = effectScope()
    scope.run(() => {
      const { navigateToResult, isOpen } = useDialogueSearch()
      isOpen.value = true

      const mockRouter = {
        push: vi.fn<(to: unknown) => Promise<unknown>>(),
      }

      const item = {
        source: 'jm',
        source_id: '1059521',
        title: '测试漫画',
        page_index: 5,
        text: '久违的与老师外出',
        box: [0.04571, 0.04689, 0.19972, 0.13751],
        other_boxes: [],
        rank_score: 1,
      }

      navigateToResult(item, mockRouter as unknown as Router)

      expect(isOpen.value).toBe(false)
      expect(mockRouter.push).toHaveBeenCalledWith({
        name: 'reader',
        params: { source: 'jm', sourceId: '1059521', page: 5 },
        query: {
          bubble_box: '0.0457,0.0469,0.1997,0.1375',
          bubble_text: '久违的与老师外出',
        },
      })
    })
    scope.stop()
  })

  it('passes same-page sibling boxes as bubble_boxes when navigating', () => {
    const scope = effectScope()
    scope.run(() => {
      const { navigateToResult } = useDialogueSearch()
      const mockRouter = { push: vi.fn<(to: unknown) => Promise<unknown>>() }

      navigateToResult(
        {
          source: 'jm',
          source_id: '1206348',
          title: '测试漫画',
          page_index: 16,
          text: '老师',
          box: [0.4288, 0.1573, 0.5077, 0.2156],
          other_boxes: [[0.6066, 0.2615, 0.7077, 0.2927]],
          rank_score: 1,
        },
        mockRouter as unknown as Router,
      )

      expect(mockRouter.push).toHaveBeenCalledWith({
        name: 'reader',
        params: { source: 'jm', sourceId: '1206348', page: 16 },
        query: {
          bubble_box: '0.4288,0.1573,0.5077,0.2156',
          bubble_boxes: '0.6066,0.2615,0.7077,0.2927',
          bubble_text: '老师',
        },
      })
    })
    scope.stop()
  })

  it('resets state and aborts in-flight search on short query, empty query, and clear()', async () => {
    let capturedSignal: AbortSignal | undefined
    vi.mocked(api.searchDialogue).mockImplementation((_q, _src, _limit, opts) => {
      capturedSignal = opts?.signal
      return new Promise<DialogueSearchResponse>(() => {})
    })

    const scope = effectScope()
    await scope.run(async () => {
      const { query, results, total, isSearching, error, isOpen, executeSearch, clear } =
        useDialogueSearch()

      isOpen.value = true
      query.value = '老师'
      await nextTick()
      void executeSearch('老师')
      expect(isSearching.value).toBe(true)
      expect(capturedSignal?.aborted).toBe(false)

      // Short query (< 2 chars) aborts request and clears results, keeping panel open
      query.value = '老'
      await nextTick()
      expect(capturedSignal?.aborted).toBe(true)
      expect(isSearching.value).toBe(false)
      expect(results.value).toEqual([])
      expect(total.value).toBe(0)
      expect(isOpen.value).toBe(true)

      // Empty query also closes panel
      query.value = ''
      await nextTick()
      expect(isOpen.value).toBe(false)

      // clear() resets query, error, results, and closes panel
      isOpen.value = true
      error.value = '临时错误'
      query.value = '台词测试'
      await nextTick()
      clear()
      expect(query.value).toBe('')
      expect(error.value).toBe('')
      expect(isOpen.value).toBe(false)
      expect(isSearching.value).toBe(false)
    })
    scope.stop()
  })

  it('aborts in-flight search when source switches while panel is closed', async () => {
    let capturedSignal: AbortSignal | undefined
    const pending = Promise.withResolvers<DialogueSearchResponse>()
    vi.mocked(api.searchDialogue).mockImplementationOnce((_q, _src, _limit, opts) => {
      capturedSignal = opts?.signal
      return pending.promise
    })

    const scope = effectScope()
    await scope.run(async () => {
      const source = ref<string | undefined>('jm')
      const { query, results, isOpen, isSearching, executeSearch } = useDialogueSearch({ source })

      query.value = '老师'
      const task = executeSearch('老师')
      expect(isSearching.value).toBe(true)
      expect(capturedSignal?.aborted).toBe(false)

      // Switching source while panel is closed aborts the old source's request
      source.value = 'local'
      await nextTick()
      expect(capturedSignal?.aborted).toBe(true)
      expect(isSearching.value).toBe(false)

      // Late resolution from the old source must neither populate results nor pop open the panel
      pending.resolve({
        results: [
          {
            source: 'jm',
            source_id: '1',
            title: 'Old Source',
            page_index: 1,
            text: '老师',
            box: [0, 0, 1, 1],
            other_boxes: [],
            rank_score: 1,
          },
        ],
        total: 1,
      })
      await task
      expect(results.value).toEqual([])
      expect(isOpen.value).toBe(false)
    })
    scope.stop()
  })
})
