import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { nextTick } from 'vue'
import { notifyAuthSuccess, notifySessionReset } from '@/api/client'
import { useAuth } from '@/composables/useAuth'
import { useImageSearch } from '@/composables/useImageSearch'

describe('useImageSearch', () => {
  const revokeObjectURLMock = vi.fn<(url: string) => void>()
  const createObjectURLMock = vi.fn<() => string>(() => 'blob:test')

  beforeEach(() => {
    vi.useFakeTimers()
    const { authRequired, authenticated, role, userId } = useAuth()
    authRequired.value = false
    authenticated.value = true
    role.value = 'admin'
    userId.value = ''
    useImageSearch().resetState()
    vi.stubGlobal(
      'fetch',
      vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(),
    )
    vi.stubGlobal('URL', {
      createObjectURL: createObjectURLMock,
      revokeObjectURL: revokeObjectURLMock,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('checks status successfully', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ available: true }),
    } as unknown as Response)

    const { isAvailable, checkStatus } = useImageSearch()
    await checkStatus()

    expect(fetch).toHaveBeenCalledWith('/api/search/image/status', expect.anything())
    expect(isAvailable.value).toBe(true)
  })

  it('handles searchWithFile correctly', async () => {
    const {
      searchWithFile,
      searchImageFile,
      searchImagePreviewUrl,
      isSearching,
      searchResults,
      error,
    } = useImageSearch()

    const mockResults = [
      { source: 'jm', source_id: '123', page_index: 5, score: 0.95, is_cover: false },
    ]

    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => mockResults,
    } as unknown as Response)

    const file = new File([''], 'test.png', { type: 'image/png' })
    const searchPromise = searchWithFile(file)

    expect(isSearching.value).toBe(true)
    expect(searchImageFile.value).toBe(file)
    await nextTick()
    expect(searchImagePreviewUrl.value).toBe('blob:test')

    await searchPromise

    expect(isSearching.value).toBe(false)
    expect(error.value).toBe('')
    expect(searchResults.value).toEqual(mockResults)
  })

  it('clears image data', async () => {
    const { searchWithFile, clearImage, searchImageFile, searchImagePreviewUrl } = useImageSearch()

    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => [],
    } as unknown as Response)

    const file = new File([''], 'test.png', { type: 'image/png' })
    await searchWithFile(file)
    await nextTick()

    expect(searchImageFile.value).not.toBeNull()
    expect(searchImagePreviewUrl.value).toBe('blob:test')

    clearImage()
    await nextTick()

    expect(searchImageFile.value).toBeNull()
    expect(searchImagePreviewUrl.value).toBeUndefined()
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:test')
  })

  it('caps auto retries at 3 attempts and allows manual recheck', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ available: false }),
    } as unknown as Response)

    const { isAvailable, checkStatus } = useImageSearch()

    // 1st attempt (initial check)
    await checkStatus()
    expect(isAvailable.value).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)

    // 2nd attempt (after 6s)
    await vi.advanceTimersByTimeAsync(6000)
    expect(fetch).toHaveBeenCalledTimes(2)

    // 3rd attempt (after another 6s)
    await vi.advanceTimersByTimeAsync(6000)
    expect(fetch).toHaveBeenCalledTimes(3)

    // Advancing further should NOT trigger any more fetches (capped at 3)
    await vi.advanceTimersByTimeAsync(6000)
    await vi.advanceTimersByTimeAsync(60000)
    expect(fetch).toHaveBeenCalledTimes(3)

    // Manual click triggers an immediate check
    const manualResult = await checkStatus(true)
    expect(manualResult).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(4)

    // Manual failed check does not resume auto polling
    await vi.advanceTimersByTimeAsync(60000)
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('suppresses auto retry when manual check is requested during in-flight fetch', async () => {
    const { promise: pendingPromise, resolve: resolveFetch } = Promise.withResolvers<Response>()
    vi.mocked(fetch).mockReturnValue(pendingPromise)

    const { checkStatus } = useImageSearch()

    // 1st attempt starts in background (auto)
    const initialPromise = checkStatus(false)
    expect(fetch).toHaveBeenCalledTimes(1)

    // User clicks while fetch is in-flight
    const manualPromise = checkStatus(true)
    expect(fetch).toHaveBeenCalledTimes(1) // reuses in-flight

    resolveFetch({
      ok: true,
      status: 200,
      json: async () => ({ available: false }),
    } as unknown as Response)

    const [res1, res2] = await Promise.all([initialPromise, manualPromise])
    expect(res1).toBe(false)
    expect(res2).toBe(false)

    // Ensure no retry timer was scheduled because manual check was requested
    await vi.advanceTimersByTimeAsync(60000)
    expect(fetch).toHaveBeenCalledTimes(1)

    vi.useRealTimers()
  })

  it('recovers availability after session reset on auth success, but skips direct-pass', async () => {
    const { authRequired, authenticated, role, userId } = useAuth()
    const { isAvailable, checkStatus } = useImageSearch()

    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ available: true }),
    } as unknown as Response)

    await checkStatus()
    expect(isAvailable.value).toBe(true)

    // Session reset clears availability
    notifySessionReset()
    expect(isAvailable.value).toBe(false)

    // Re-authenticating as regular guest re-schedules status probe and recovers button
    authRequired.value = true
    authenticated.value = true
    role.value = 'guest'
    userId.value = 'guest:8'
    notifyAuthSuccess()

    await vi.advanceTimersByTimeAsync(3000)
    expect(isAvailable.value).toBe(true)

    // Switching to direct-pass resets and does NOT re-probe /api/search/image/status
    vi.mocked(fetch).mockClear()
    userId.value = 'direct:jm:42'
    notifySessionReset()
    notifyAuthSuccess()

    await vi.advanceTimersByTimeAsync(3000)
    expect(isAvailable.value).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('resets isSearching immediately when clearImage is called mid-flight', async () => {
    const deferred = Promise.withResolvers<Response>()
    vi.mocked(fetch).mockReturnValueOnce(deferred.promise)

    const { searchWithFile, clearImage, isSearching } = useImageSearch()
    const file = new File(['abc'], 'query.png', { type: 'image/png' })
    const pending = searchWithFile(file)
    expect(isSearching.value).toBe(true)

    clearImage()
    expect(isSearching.value).toBe(false)

    deferred.reject(new DOMException('Aborted', 'AbortError'))
    await pending
    expect(isSearching.value).toBe(false)
  })

  it('aborts in-flight checkStatus fetch signal when resetState is called', async () => {
    let capturedSignal: AbortSignal | undefined
    vi.mocked(fetch).mockImplementationOnce((_input, init) => {
      capturedSignal = init?.signal ?? undefined
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    })

    const { checkStatus, resetState, isChecking, isAvailable } = useImageSearch()
    const checkPromise = checkStatus()
    expect(isChecking.value).toBe(true)
    expect(capturedSignal?.aborted).toBe(false)

    resetState()
    expect(capturedSignal?.aborted).toBe(true)
    expect(isChecking.value).toBe(false)
    expect(await checkPromise).toBe(false)
    expect(isAvailable.value).toBe(false)
  })

  it('cancels pending retry timer when resetState is called', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ available: false }),
    } as unknown as Response)

    const { checkStatus, resetState } = useImageSearch()
    await checkStatus()
    expect(fetch).toHaveBeenCalledTimes(1)

    resetState()
    await vi.advanceTimersByTimeAsync(12000)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('handles DragEvent drop by picking first image only when image search is available', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [],
    } as unknown as Response)

    const { isAvailable, handleDrop, searchImageFile } = useImageSearch()
    const textFile = new File(['hello'], 'note.txt', { type: 'text/plain' })
    const imageFile = new File(['img'], 'cover.png', { type: 'image/png' })

    const createDropEvent = (files: File[] | null) => {
      const preventDefault = vi.fn<() => void>()
      const event = {
        dataTransfer: files ? { files } : null,
        preventDefault,
      } as unknown as DragEvent
      return { event, preventDefault }
    }

    // Unavailable: drop is ignored
    isAvailable.value = false
    const unavailableDrop = createDropEvent([imageFile])
    handleDrop(unavailableDrop.event)
    expect(searchImageFile.value).toBeNull()
    expect(unavailableDrop.preventDefault).not.toHaveBeenCalled()

    // Available: empty dataTransfer and non-image files are ignored
    isAvailable.value = true
    const emptyDrop = createDropEvent(null)
    handleDrop(emptyDrop.event)
    expect(searchImageFile.value).toBeNull()

    const nonImageDrop = createDropEvent([textFile])
    handleDrop(nonImageDrop.event)
    expect(searchImageFile.value).toBeNull()
    expect(nonImageDrop.preventDefault).not.toHaveBeenCalled()

    // Available: first image picked from multi-file drop and prevents default
    const mixedDrop = createDropEvent([textFile, imageFile])
    handleDrop(mixedDrop.event)
    expect(mixedDrop.preventDefault).toHaveBeenCalledTimes(1)
    expect(searchImageFile.value).toBe(imageFile)
  })
})
