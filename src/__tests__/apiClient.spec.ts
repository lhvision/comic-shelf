/**
 * @file apiClient.spec.ts
 * @description 验证 api 客户端各端点及 buildQueryString 声明式对象过滤与 URL 查询参数组装契约。
 */

import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import {
  api,
  buildQueryString,
  combineSignals,
  coverFileUrl,
  chapterCoverUrl,
  pageFileUrl,
  pageThumbUrl,
  resolvePageCacheVersion,
  withWidth,
} from '@/api/client'
import {
  clearApiCaches,
  clearApiDetailCache,
  MAX_MEMOIZED_DETAIL_ENTRIES,
  onUnauthorized,
  peekCachedDetail,
  setStoredToken,
} from '@/api/core/http'

function mockJsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function getCalledUrl(mock: ReturnType<typeof vi.fn<typeof fetch>>): string {
  const arg = mock.mock.calls[0]?.[0]
  if (typeof arg === 'string') return arg
  if (arg instanceof URL) return arg.toString()
  if (
    arg &&
    typeof arg === 'object' &&
    'url' in arg &&
    typeof (arg as { url: unknown }).url === 'string'
  ) {
    return (arg as { url: string }).url
  }
  return ''
}

describe('buildQueryString object filtering', () => {
  it('filters undefined, null, and empty string entries declaratively', () => {
    expect(buildQueryString()).toBe('')
    expect(buildQueryString({})).toBe('')
    expect(
      buildQueryString({
        a: 'hello',
        b: undefined,
        c: null,
        d: '',
        num: 42,
        bool: true,
      }),
    ).toBe('a=hello&num=42&bool=true')
  })

  it('filters whitespace-only strings and correctly serializes boolean values', () => {
    expect(
      buildQueryString({
        search: '   ',
        valid: 'ok',
        flag: false,
      }),
    ).toBe('valid=ok&flag=false')
  })

  it('joins array values into comma-separated strings', () => {
    expect(
      buildQueryString({
        tags: ['纯爱', '全彩', '  ', ''],
        emptyArray: [],
      }),
    ).toBe('tags=%E7%BA%AF%E7%88%B1%2C%E5%85%A8%E5%BD%A9')
  })
})

describe('api client query assembly', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('assembles library query parameters cleanly without undefined or default values', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      mockJsonResponse({
        items: [],
        total: 0,
        page: 1,
        page_size: 24,
        has_more: false,
      }),
    )
    globalThis.fetch = fetchMock

    await api.library({
      page: 2,
      page_size: 48,
      source: 'jm',
      q: '同人',
      tags: '纯爱,全彩',
      status: 'all', // Should be omitted since 'all' is default
      sort: 'recent', // Should be omitted since 'recent' is default
      favorite: false, // Should be omitted since falsy
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const calledUrl = getCalledUrl(fetchMock)
    expect(calledUrl).toContain('/library?')
    expect(calledUrl).toContain('page=2')
    expect(calledUrl).toContain('page_size=48')
    expect(calledUrl).toContain('source=jm')
    expect(calledUrl).toContain('q=%E5%90%8C%E4%BA%BA')
    expect(calledUrl).toContain('tags=%E7%BA%AF%E7%88%B1%2C%E5%85%A8%E5%BD%A9')
    expect(calledUrl).not.toContain('status=')
    expect(calledUrl).not.toContain('sort=')
    expect(calledUrl).not.toContain('favorite=')
  })

  it('correctly includes status, sort, and favorite when non-default', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      mockJsonResponse({
        items: [],
        total: 0,
        page: 1,
        page_size: 24,
        has_more: false,
      }),
    )
    globalThis.fetch = fetchMock

    await api.library({
      status: 'reading',
      sort: 'pages',
      favorite: true,
    })

    const calledUrl = getCalledUrl(fetchMock)
    expect(calledUrl).toContain('status=reading')
    expect(calledUrl).toContain('sort=pages')
    expect(calledUrl).toContain('favorite=true')
  })

  it('correctly falls back to tag when tags is empty string', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      mockJsonResponse({
        items: [],
        total: 0,
        page: 1,
        page_size: 24,
        has_more: false,
      }),
    )
    globalThis.fetch = fetchMock

    await api.library({
      tags: '',
      tag: '单标签',
    })

    const calledUrl = getCalledUrl(fetchMock)
    expect(calledUrl).toContain('tags=%E5%8D%95%E6%A0%87%E7%AD%BE')
  })

  it('assembles libraryFacets query parameters cleanly', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      mockJsonResponse({
        total: 0,
        reading: 0,
        completed: 0,
        favorites: 0,
        tags: [],
      }),
    )
    globalThis.fetch = fetchMock

    await api.libraryFacets('picacg', true)
    const calledUrl = getCalledUrl(fetchMock)
    expect(calledUrl).toContain('/library/facets?source=picacg&bypass_cache=true')
  })

  it('assembles uploadPages and replaceComicPages query parameters via declarative object filtering', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() =>
      Promise.resolve(
        mockJsonResponse({
          source: 'local',
          source_id: 'test_id',
        }),
      ),
    )
    globalThis.fetch = fetchMock

    const testFile = new File(['dummy'], 'page1.jpg', { type: 'image/jpeg' })

    // 1. With chapter and title
    await api.uploadPages('local', 'test_id', [testFile], 'chap_1', '第一话')
    expect(getCalledUrl(fetchMock)).toContain('/library/local/test_id/upload-pages?')
    expect(getCalledUrl(fetchMock)).toContain('chapter_id=chap_1')
    expect(getCalledUrl(fetchMock)).toContain('new_chapter_title=%E7%AC%AC%E4%B8%80%E8%AF%9D')

    // 2. Without chapter or title -> zero query string
    fetchMock.mockClear()
    await api.uploadPages('local', 'test_id', [testFile])
    expect(getCalledUrl(fetchMock)).toBe('/api/library/local/test_id/upload-pages')

    // 3. replaceComicPages with chapter
    fetchMock.mockClear()
    await api.replaceComicPages('local', 'test_id', [testFile], 'chap_2')
    expect(getCalledUrl(fetchMock)).toContain(
      '/library/local/test_id/replace-pages?chapter_id=chap_2',
    )

    // 4. replaceComicPages without chapter -> zero query string
    fetchMock.mockClear()
    await api.replaceComicPages('local', 'test_id', [testFile])
    expect(getCalledUrl(fetchMock)).toBe('/api/library/local/test_id/replace-pages')
  })

  it('assembles discoveryRanking query parameters via declarative object filtering', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() =>
      Promise.resolve(
        mockJsonResponse({
          items: [],
        }),
      ),
    )
    globalThis.fetch = fetchMock

    // Without refresh
    await api.discoveryRanking('month', false)
    expect(getCalledUrl(fetchMock)).toBe('/api/discovery/ranking?timeframe=month')

    // With refresh
    fetchMock.mockClear()
    await api.discoveryRanking('day', true)
    expect(getCalledUrl(fetchMock)).toBe('/api/discovery/ranking?timeframe=day&refresh=true')

    // With undefined timeframe and refresh=true
    fetchMock.mockClear()
    await api.discoveryRanking(undefined, true)
    expect(getCalledUrl(fetchMock)).toBe('/api/discovery/ranking?timeframe=week&refresh=true')

    // With explicit source
    fetchMock.mockClear()
    await api.discoveryRanking('picacg', 'week', false)
    expect(getCalledUrl(fetchMock)).toBe('/api/discovery/ranking?source=picacg&timeframe=week')

    // With explicit source, undefined timeframe, and refresh=true
    fetchMock.mockClear()
    await api.discoveryRanking('picacg', undefined, true)
    expect(getCalledUrl(fetchMock)).toBe(
      '/api/discovery/ranking?source=picacg&timeframe=week&refresh=true',
    )
  })

  it('assembles coverFileUrl and chapterCoverUrl via buildQueryString', () => {
    expect(coverFileUrl('jm', '12345', 1)).toBe('/api/library/jm/12345/covers/1/file.webp')
    expect(coverFileUrl('jm', '12345', 1, 360)).toBe(
      '/api/library/jm/12345/covers/1/file.webp?w=360',
    )

    expect(chapterCoverUrl('jm', '12345', 'c1')).toBe(
      '/api/library/jm/12345/chapters/c1/cover.webp',
    )
    expect(chapterCoverUrl('jm', '12345', 'c1', 720)).toBe(
      '/api/library/jm/12345/chapters/c1/cover.webp?w=720',
    )
    expect(chapterCoverUrl('jm', '12345', 'c1', 360, '2026-12-04 16:00:00')).toBe(
      '/api/library/jm/12345/chapters/c1/cover.webp?w=360&v=2026-12-04+16%3A00%3A00',
    )

    expect(pageThumbUrl('jm', '12345', 3)).toBe('/api/library/jm/12345/pages/3/thumbnail.webp')
    expect(pageThumbUrl('jm', '12345', 3, '2026-12-04')).toBe(
      '/api/library/jm/12345/pages/3/thumbnail.webp?v=2026-12-04',
    )
  })

  it('resolves page cache version from custom_pages updated_at or raw.groups_revision', () => {
    expect(resolvePageCacheVersion(undefined)).toBeUndefined()
    expect(
      resolvePageCacheVersion({
        custom_pages: false,
        updated_at: '2026-12-04 12:00:00',
        raw: {},
      }),
    ).toBeUndefined()
    expect(
      resolvePageCacheVersion({
        custom_pages: true,
        updated_at: '2026-12-04 12:00:01',
        raw: {},
      }),
    ).toBe('2026-12-04 12:00:01')
    expect(
      resolvePageCacheVersion({
        custom_pages: false,
        updated_at: '2026-12-04 12:00:00',
        raw: { groups_revision: '2026-12-04 12:05:00' },
      }),
    ).toBe('2026-12-04 12:05:00')
  })

  it('normalizes ext leading dots, falls back to /file, and appends cache version in pageFileUrl', () => {
    expect(pageFileUrl('jm', '12345', 1)).toBe('/api/library/jm/12345/pages/1/file')
    expect(pageFileUrl('jm', '12345', 1, '.webp')).toBe('/api/library/jm/12345/pages/1/file.webp')
    expect(pageFileUrl('jm', '12345', 2, 'AVIF')).toBe('/api/library/jm/12345/pages/2/file.avif')
    expect(pageFileUrl('jm', '12345', 3, { ext: '.jpg', v: '2026-12-04' })).toBe(
      '/api/library/jm/12345/pages/3/file.jpg?v=2026-12-04',
    )
    expect(pageFileUrl('jm', '12345', 4, { ext: '  ', v: '123' })).toBe(
      '/api/library/jm/12345/pages/4/file?v=123',
    )
    expect(pageFileUrl('jm', '12345', 5, { ext: '../bad' })).toBe(
      '/api/library/jm/12345/pages/5/file',
    )
  })

  it('invokes importComic with default 180s timeout and supports options', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() =>
      Promise.resolve(
        mockJsonResponse({
          meta: { source: 'jm', source_id: '123456' },
          from_cache: false,
          prefetched: 0,
          warnings: [],
        }),
      ),
    )
    globalThis.fetch = fetchMock

    await api.importComic({ source: 'jm', id: '123456' })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(getCalledUrl(fetchMock)).toBe('/api/library/import')
    const init = fetchMock.mock.calls[0]?.[1]
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe(JSON.stringify({ source: 'jm', id: '123456' }))

    // Test with custom signal / options
    fetchMock.mockClear()
    const controller = new AbortController()
    await api.importComic({ source: 'picacg', id: 'abcdef' }, { signal: controller.signal })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(getCalledUrl(fetchMock)).toBe('/api/library/import')
    const init2 = fetchMock.mock.calls[0]?.[1]
    expect(init2?.body).toBe(JSON.stringify({ source: 'picacg', id: 'abcdef' }))
  })
})

describe('combineSignals and withWidth', () => {
  it('combines timeout and caller abort signals via native AbortSignal.any and clears timer on cleanup', () => {
    vi.useFakeTimers()
    try {
      // 1. Timeout triggers TimeoutError
      const { signal: timeoutSig, cleanup: cleanupTimeout } = combineSignals(50)
      expect(timeoutSig.aborted).toBe(false)
      vi.advanceTimersByTime(50)
      expect(timeoutSig.aborted).toBe(true)
      expect((timeoutSig.reason as DOMException)?.name).toBe('TimeoutError')
      cleanupTimeout()

      // 2. Cleanup prevents timeout abort
      const { signal: cleanedSig, cleanup } = combineSignals(50)
      cleanup()
      vi.advanceTimersByTime(100)
      expect(cleanedSig.aborted).toBe(false)

      // 3. Caller abort propagates reason immediately
      const caller = new AbortController()
      const { signal: combined, cleanup: cleanupCombined } = combineSignals(5000, caller.signal)
      expect(combined.aborted).toBe(false)
      caller.abort('user-cancel')
      expect(combined.aborted).toBe(true)
      expect(combined.reason).toBe('user-cancel')
      cleanupCombined()

      // 4. Already-aborted caller signal short-circuits without waiting for timer
      const preAborted = new AbortController()
      preAborted.abort('already-aborted')
      const { signal: immediateSig, cleanup: cleanupImmediate } = combineSignals(
        5000,
        preAborted.signal,
      )
      expect(immediateSig.aborted).toBe(true)
      expect(immediateSig.reason).toBe('already-aborted')
      cleanupImmediate()
    } finally {
      vi.useRealTimers()
    }
  })

  it('adds or updates width query param via URL.parse while preserving data/blob schemes', () => {
    expect(withWidth('', 360)).toBe('')
    expect(withWidth('data:image/webp;base64,AAA', 360)).toBe('data:image/webp;base64,AAA')
    expect(withWidth('blob:http://localhost/abc', 360)).toBe('blob:http://localhost/abc')
    expect(withWidth('/api/library/jm/1/covers/1/file.webp', 360)).toBe(
      '/api/library/jm/1/covers/1/file.webp?w=360',
    )
    expect(withWidth('/api/library/jm/1/covers/1/file.webp?w=720&v=2', 360)).toBe(
      '/api/library/jm/1/covers/1/file.webp?w=360&v=2',
    )
    expect(withWidth('https://cdn.example.com/cover.webp?v=1', 360)).toBe(
      'https://cdn.example.com/cover.webp?v=1&w=360',
    )
    expect(withWidth('http://[invalid', 360)).toBe('http://[invalid?w=360')
  })

  it('isolates caller abort signal from shared memoizedDetail in-flight request', async () => {
    let resolveFetch!: (resp: Response) => void
    const pendingFetch = new Promise<Response>((resolve) => {
      resolveFetch = resolve
    })
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((_input, init) => {
      const sig = init?.signal
      return new Promise<Response>((resolve, reject) => {
        if (sig?.aborted) {
          reject(sig.reason)
          return
        }
        sig?.addEventListener('abort', () => reject(sig.reason), { once: true })
        void pendingFetch.then(resolve, reject)
      })
    })
    globalThis.fetch = fetchMock

    const c1 = new AbortController()
    const c2 = new AbortController()
    const p1 = api.detail('jm', '286368', { signal: c1.signal, bypassCache: true })
    const p2 = api.detail('jm', '286368', { signal: c2.signal })

    // Aborting caller 1 must not abort the underlying shared fetch or reject caller 2
    c1.abort(new DOMException('Aborted', 'AbortError'))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    resolveFetch(
      mockJsonResponse({
        meta: {
          source: 'jm',
          source_id: '286368',
          display_id: 'JM286368',
          title: 'Shared Detail',
          page_count: 100,
          pages: [],
          chapters: [],
        },
        cached_pages: 100,
        cache_complete: true,
        cover_paths: [],
      }),
    )

    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.meta.title).toBe('Shared Detail')
    expect(r2.meta.title).toBe('Shared Detail')
  })

  it('evicts least-recently-used entries from memoizedDetail when exceeding cap', async () => {
    clearApiDetailCache()
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const id = url.split('/').pop() || '0'
      return Promise.resolve(
        mockJsonResponse({
          meta: {
            source: 'jm',
            source_id: id,
            display_id: `JM${id}`,
            title: `Book ${id}`,
            page_count: 10,
            pages: [],
            chapters: [],
          },
          cached_pages: 10,
          cache_complete: true,
          cover_paths: [],
        }),
      )
    })
    globalThis.fetch = fetchMock

    for (let i = 1; i <= MAX_MEMOIZED_DETAIL_ENTRIES; i++) {
      await api.detail('jm', String(i))
    }
    expect(fetchMock).toHaveBeenCalledTimes(MAX_MEMOIZED_DETAIL_ENTRIES)

    // Promote entry '1' to MRU; inserting one more entry should evict '2' while keeping '1'
    await api.detail('jm', '1')
    expect(fetchMock).toHaveBeenCalledTimes(MAX_MEMOIZED_DETAIL_ENTRIES)

    await api.detail('jm', String(MAX_MEMOIZED_DETAIL_ENTRIES + 1))
    expect(fetchMock).toHaveBeenCalledTimes(MAX_MEMOIZED_DETAIL_ENTRIES + 1)

    // '1' is still cached (0 extra fetch); '2' was evicted (1 extra fetch)
    await api.detail('jm', '1')
    expect(fetchMock).toHaveBeenCalledTimes(MAX_MEMOIZED_DETAIL_ENTRIES + 1)

    await api.detail('jm', '2')
    expect(fetchMock).toHaveBeenCalledTimes(MAX_MEMOIZED_DETAIL_ENTRIES + 2)
  })

  it('does not evict a newer memoizedDetail entry when an older bypassed request rejects later', async () => {
    clearApiDetailCache()
    let rejectFirst!: (reason?: unknown) => void
    let callCount = 0
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() => {
      callCount += 1
      if (callCount === 1) {
        return new Promise<Response>((_resolve, reject) => {
          rejectFirst = reject
        })
      }
      return Promise.resolve(
        mockJsonResponse({
          meta: {
            source: 'jm',
            source_id: '777',
            display_id: 'JM777',
            title: 'Fresh Detail',
            page_count: 12,
            pages: [],
            chapters: [],
          },
          cached_pages: 12,
          cache_complete: true,
          cover_paths: [],
        }),
      )
    })
    globalThis.fetch = fetchMock

    const firstPromise = api.detail('jm', '777')
    const secondResult = await api.detail('jm', '777', { bypassCache: true })
    expect(secondResult.meta.title).toBe('Fresh Detail')
    expect(fetchMock).toHaveBeenCalledTimes(2)

    rejectFirst(new Error('stale request timed out'))
    await expect(firstPromise).rejects.toThrow('stale request timed out')

    // Subsequent call must still hit the fresh cached entry instead of re-fetching
    const thirdResult = await api.detail('jm', '777')
    expect(thirdResult.meta.title).toBe('Fresh Detail')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('exposes synchronous resolved detail via peekCachedDetail and respects cache clearing', async () => {
    clearApiDetailCache()
    let resolveFetch!: (res: Response) => void
    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve
        }),
    )

    const pending = api.detail('jm', '888')
    expect(peekCachedDetail('jm', '888')).toBeUndefined()

    resolveFetch(
      mockJsonResponse({
        meta: {
          source: 'jm',
          source_id: '888',
          display_id: 'JM888',
          title: 'Prefetched Comic',
          page_count: 18,
          pages: [],
          chapters: [],
        },
        cached_pages: 18,
        cache_complete: true,
        cover_paths: [],
      }),
    )
    const data = await pending
    expect(peekCachedDetail('jm', '888')).toBe(data)

    clearApiDetailCache('jm', '888')
    expect(peekCachedDetail('jm', '888')).toBeUndefined()
  })

  it('keeps detailMemoStore LRU aligned when peeking a cached detail', async () => {
    clearApiDetailCache()
    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const id = url.split('/').pop() ?? '0'
      return mockJsonResponse({
        meta: {
          source: 'jm',
          source_id: id,
          display_id: `JM${id}`,
          title: `Comic ${id}`,
          page_count: 1,
          pages: [],
          chapters: [],
        },
        cached_pages: 1,
        cache_complete: true,
        cover_paths: [],
      })
    })

    // 填满 50 条 LRU，其中 id=1 是最早写入的条目
    for (let i = 1; i <= MAX_MEMOIZED_DETAIL_ENTRIES; i++) {
      await api.detail('jm', String(i))
    }
    // 仅通过 peekCachedDetail 触碰 id=1，应同步刷新 detailMemoStore 序位，使其不再是待淘汰最旧项
    expect(peekCachedDetail('jm', '1')?.meta.source_id).toBe('1')

    // 写入第 51 条：被淘汰的应是 id=2，而非刚被 peek 过的 id=1
    await api.detail('jm', String(MAX_MEMOIZED_DETAIL_ENTRIES + 1))
    expect(peekCachedDetail('jm', '1')).toBeDefined()
    expect(peekCachedDetail('jm', '2')).toBeUndefined()
  })

  it('skips global onUnauthorized hook on login/claimPass 401s while keeping it on regular endpoints', async () => {
    const unauthorizedSpy = vi.fn<() => void>()
    const stop = onUnauthorized(unauthorizedSpy)
    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async () => {
      return new Response(JSON.stringify({ detail: '口令错误' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    try {
      await expect(api.login('wrong-secret')).rejects.toThrow('口令错误')
      await expect(api.claimPass({ token: 'bad-token', pin: '1234' })).rejects.toThrow('口令错误')
      expect(unauthorizedSpy).not.toHaveBeenCalled()

      await expect(api.library()).rejects.toThrow('口令错误')
      expect(unauthorizedSpy).toHaveBeenCalledTimes(1)
    } finally {
      stop()
    }
  })

  it('forwards RequestOptions timeoutMs on getReadingProgress and sets low fetch priority on background endpoints', async () => {
    vi.useFakeTimers()
    clearApiCaches()
    const capturedInits: Array<RequestInit & { priority?: string }> = []
    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation((_input, init) => {
      capturedInits.push((init ?? {}) as RequestInit & { priority?: string })
      if (capturedInits.length === 1) {
        // Stalled request for timeoutMs: 600 verification
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'))
          })
        })
      }
      return Promise.resolve(mockJsonResponse([]))
    })

    try {
      const pendingProgress = api.getReadingProgress('jm', '123', { timeoutMs: 600 })
      const settledError = pendingProgress.then(
        () => null,
        (err: unknown) => err,
      )
      await vi.advanceTimersByTimeAsync(650)
      const timeoutError = await settledError
      expect(timeoutError).toBeInstanceOf(DOMException)
      expect((timeoutError as DOMException).name).toBe('TimeoutError')
      expect((timeoutError as DOMException).message).toContain('请求超时')

      await api.cacheJobs()
      await api.imageSearchStatus()
      await api.providers()

      expect(capturedInits[1]?.priority).toBe('low')
      expect(capturedInits[2]?.priority).toBe('low')
      expect(capturedInits[3]?.priority).toBe('low')
    } finally {
      clearApiCaches()
      vi.useRealTimers()
    }
  })

  it('omits auth token query parameter from discoveryCoverUrl so secrets never leak in URLs', () => {
    setStoredToken('guest-pass-token')
    try {
      const url = api.discoveryCoverUrl('picacg', 'abc123', 'https://example.com/cover.jpg')
      expect(url).toContain('/api/discovery/cover?')
      expect(url).toContain('source=picacg')
      expect(url).toContain('source_id=abc123')
      expect(url).not.toContain('token=')
      expect(url).not.toContain('guest-pass-token')
    } finally {
      setStoredToken('')
    }
  })

  it('sends same-origin credentials, omits Authorization without guest token, and never stores or sends cs_curator_* tokens', async () => {
    const capturedInits: RequestInit[] = []
    globalThis.fetch = vi.fn<typeof fetch>().mockImplementation(async (_input, init) => {
      capturedInits.push(init ?? {})
      return mockJsonResponse({ ok: true })
    })

    try {
      // 1. No stored token -> credentials: 'same-origin' and NO Authorization header
      setStoredToken('')
      await api.health()
      expect(capturedInits[0]?.credentials).toBe('same-origin')
      expect(new Headers(capturedInits[0]?.headers).has('Authorization')).toBe(false)

      // 2. setStoredToken refuses to persist cs_curator_* session tokens
      setStoredToken('cs_curator_should_not_persist')
      expect(localStorage.getItem('comic-shelf:auth-token')).toBeNull()

      // 3. Even if legacy storage contained cs_curator_*, request() omits Authorization Bearer
      localStorage.setItem('comic-shelf:auth-token', 'cs_curator_legacy_pre_upgrade')
      await api.health()
      expect(new Headers(capturedInits[1]?.headers).has('Authorization')).toBe(false)

      // 4. Regular guest pass token IS sent alongside same-origin cookies
      setStoredToken('guest-roam-pass-123')
      await api.health()
      expect(capturedInits[2]?.credentials).toBe('same-origin')
      expect(new Headers(capturedInits[2]?.headers).get('Authorization')).toBe(
        'Bearer guest-roam-pass-123',
      )
    } finally {
      setStoredToken('')
    }
  })
})
