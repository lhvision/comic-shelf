import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { nextTick, ref } from 'vue'
import { notifySessionReset, onUnauthorized } from '@/api/core/http'
import {
  clampFramePlaybackFps,
  defaultFrameLoader,
  DEFAULT_FRAME_PLAYBACK_FPS,
  FRAME_PLAYBACK_FPS_STORAGE_KEY,
  getFramePlaybackFpsStorageKey,
  stepFramePlaybackFpsPreset,
  useFramePlayback,
  type DecodedFrame,
  type FrameLoader,
} from '@/composables/useFramePlayback'
import { useAutoTurn } from '@/composables/useAutoTurn'
import { useReaderKeyboard } from '@/composables/useReaderKeyboard'
import { DEFAULT_SETTINGS } from '@/composables/useReaderSettings'
import type { PageRecord } from '@/types'
import { flushAsync, withSetup } from './testUtils'

function createFakeRaf() {
  let nextId = 1
  let now = 0
  const callbacks = new Map<number, FrameRequestCallback>()

  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
    const id = nextId
    nextId += 1
    callbacks.set(id, cb)
    return id
  })

  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id: number) => {
    callbacks.delete(id)
  })

  function step(deltaMs: number) {
    now += deltaMs
    const snapshot = Array.from(callbacks.entries())
    callbacks.clear()
    for (const [, cb] of snapshot) {
      cb(now)
    }
  }

  return { step }
}

function makeFakeFrame(id: number, onClose?: () => void): DecodedFrame {
  return {
    source: { id } as unknown as CanvasImageSource,
    width: 1280,
    height: 720,
    close: onClose,
  }
}

describe('useFramePlayback pure helpers', () => {
  it('clamps FPS to 0.5..8 with 1 decimal place and falls back to default on invalid inputs', () => {
    expect(clampFramePlaybackFps(2.5)).toBe(2.5)
    expect(clampFramePlaybackFps(0)).toBe(0.5)
    expect(clampFramePlaybackFps(-5)).toBe(0.5)
    expect(clampFramePlaybackFps(24)).toBe(8)
    expect(clampFramePlaybackFps(1.46)).toBe(1.5)
    expect(clampFramePlaybackFps(Number.NaN)).toBe(DEFAULT_FRAME_PLAYBACK_FPS)
    expect(clampFramePlaybackFps('24')).toBe(DEFAULT_FRAME_PLAYBACK_FPS)
  })

  it('steps across FPS presets upward and downward cleanly', () => {
    expect(stepFramePlaybackFpsPreset(1, 1)).toBe(1.5)
    expect(stepFramePlaybackFpsPreset(2, 1)).toBe(3)
    expect(stepFramePlaybackFpsPreset(4, 1)).toBe(4)
    expect(stepFramePlaybackFpsPreset(8, 1)).toBe(8)
    expect(stepFramePlaybackFpsPreset(4, -1)).toBe(3)
    expect(stepFramePlaybackFpsPreset(0.5, -1)).toBe(0.5)
    expect(stepFramePlaybackFpsPreset(2.5, 1)).toBe(3)
    expect(stepFramePlaybackFpsPreset(2.5, -1)).toBe(2)
  })

  it('isolates FPS storage keys by user identity and blocks direct-pass sandbox persistence', () => {
    expect(getFramePlaybackFpsStorageKey('default', 'unauthorized', true)).toBeNull()
    expect(getFramePlaybackFpsStorageKey('direct:jm:123', 'guest', true)).toBeNull()
    expect(getFramePlaybackFpsStorageKey('default', 'admin', false)).toBe(
      FRAME_PLAYBACK_FPS_STORAGE_KEY,
    )
    expect(getFramePlaybackFpsStorageKey('default', 'guest', true)).toBe(
      `${FRAME_PLAYBACK_FPS_STORAGE_KEY}:guest:anon`,
    )
    expect(getFramePlaybackFpsStorageKey('alice', 'guest', true)).toBe(
      `${FRAME_PLAYBACK_FPS_STORAGE_KEY}:alice`,
    )
  })
})

describe('useFramePlayback engine', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('respects reducedMotion by staying paused on open while still decoding the initial frame', async () => {
    createFakeRaf()
    const loadedUrls: string[] = []
    const loader: FrameLoader = async (url) => {
      loadedUrls.push(url)
      return makeFakeFrame(loadedUrls.length)
    }

    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'local',
        sourceId: 'tiya-frames',
        pages: [1, 2, 3, 4],
        initialPage: 2,
        reducedMotion: true,
        frameLoader: loader,
      }),
    )

    await flushAsync()
    expect(state.playing.value).toBe(false)
    expect(state.currentIndex.value).toBe(1)
    expect(state.currentPage.value).toBe(2)
    expect(state.activeFrame.value).not.toBeNull()
    expect(state.buffering.value).toBe(false)
    app.unmount()
  })

  it('advances frames at configured FPS, stops at end without per-frame commit, and commits on stop', async () => {
    const raf = createFakeRaf()
    const onCommitPage = vi.fn<(page: number) => void>()
    const loader: FrameLoader = async (url) => makeFakeFrame(url.length)

    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'local',
        sourceId: 'short-clip',
        pages: [1, 2, 3],
        initialPage: 1,
        reducedMotion: false,
        onCommitPage,
        frameLoader: loader,
      }),
    )

    await flushAsync()
    state.setFps(8) // 125ms per frame
    expect(state.playing.value).toBe(true)
    expect(state.currentPage.value).toBe(1)

    // First rAF primes the useRafFn internal previousFrameTimestamp
    raf.step(16)
    raf.step(50)
    expect(state.currentPage.value).toBe(1)

    raf.step(80)
    expect(state.currentPage.value).toBe(2)
    expect(onCommitPage).not.toHaveBeenCalled()

    raf.step(125)
    expect(state.currentPage.value).toBe(3)
    expect(onCommitPage).not.toHaveBeenCalled()

    // Next interval hits end of scope -> stops and commits final page once
    raf.step(125)
    expect(state.playing.value).toBe(false)
    expect(state.currentPage.value).toBe(3)
    expect(onCommitPage).toHaveBeenCalledTimes(1)
    expect(onCommitPage).toHaveBeenCalledWith(3)

    app.unmount()
  })

  it('wraps seamlessly back to frame 0 when loop is enabled', async () => {
    const raf = createFakeRaf()
    const loader: FrameLoader = async (url) => makeFakeFrame(url.length)

    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'local',
        sourceId: 'loop-clip',
        pages: [10, 11],
        initialPage: 10,
        reducedMotion: false,
        frameLoader: loader,
      }),
    )

    await flushAsync()
    state.setFps(8)
    state.toggleLoop()

    raf.step(16)
    raf.step(130)
    expect(state.currentPage.value).toBe(11)

    raf.step(130)
    expect(state.currentPage.value).toBe(10)
    expect(state.playing.value).toBe(true)

    app.unmount()
  })

  it('holds the previous frame and sets buffering instead of dropping frames when next frame is pending', async () => {
    const raf = createFakeRaf()
    const pendingResolvers = new Map<string, (frame: DecodedFrame) => void>()
    const frame1 = makeFakeFrame(1)
    const frame2 = makeFakeFrame(2)

    const loader: FrameLoader = (url) =>
      new Promise<DecodedFrame>((resolve) => {
        if (url.includes('/pages/1/')) {
          resolve(frame1)
          return
        }
        pendingResolvers.set(url, resolve)
      })

    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'local',
        sourceId: 'slow-clip',
        pages: [1, 2],
        initialPage: 1,
        reducedMotion: true,
        frameLoader: loader,
      }),
    )

    await flushAsync()
    expect(state.activeFrame.value).toStrictEqual(frame1)

    // Start playback while frame 2 is still in flight
    state.setFps(8)
    state.play()
    raf.step(16)
    raf.step(150)

    expect(state.buffering.value).toBe(true)
    expect(state.currentPage.value).toBe(1)
    expect(state.activeFrame.value).toStrictEqual(frame1)

    // Resolve frame 2 -> warmup completes, then next rAF advances smoothly without skipping
    const page2Entry = Array.from(pendingResolvers.entries()).find(([url]) =>
      url.includes('/pages/2/'),
    )
    expect(page2Entry).toBeDefined()
    page2Entry![1](frame2)
    await flushAsync()

    expect(state.buffering.value).toBe(false)
    raf.step(130)
    expect(state.currentPage.value).toBe(2)
    expect(state.activeFrame.value).toStrictEqual(frame2)

    app.unmount()
  })

  it('closes evicted bitmaps outside the sliding window and on scope dispose', async () => {
    createFakeRaf()
    const closeSpies = new Map<number, ReturnType<typeof vi.fn<() => void>>>()
    const pages = Array.from({ length: 40 }, (_, index) => index + 1)
    const loader: FrameLoader = async (url) => {
      const match = /\/pages\/(\d+)\//.exec(url)
      const pageNum = match ? Number(match[1]) : 0
      const closeSpy = vi.fn<() => void>()
      closeSpies.set(pageNum, closeSpy)
      return makeFakeFrame(pageNum, closeSpy)
    }

    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'local',
        sourceId: 'big-clip',
        pages,
        initialPage: 1,
        reducedMotion: true,
        frameLoader: loader,
      }),
    )

    await flushAsync()
    expect(closeSpies.get(1)).toBeDefined()

    // Jump far ahead so page 1 falls outside the backward window (4 frames)
    state.seekToIndex(30)
    await flushAsync()
    expect(closeSpies.get(1)).toHaveBeenCalledTimes(1)

    // Unmount closes remaining cached bitmaps
    app.unmount()
    expect(closeSpies.get(31)).toHaveBeenCalledTimes(1)
  })

  it('throttles uncached remote pages to max 2 concurrent requests and exposes hint flag', async () => {
    createFakeRaf()
    let activeCount = 0
    let peakCount = 0
    const resolvers: Array<() => void> = []
    const pageRecords = new Map<number, PageRecord>(
      [1, 2, 3, 4, 5, 6].map((page) => [
        page,
        { index: page, file: `${page}.jpg`, ext: '.jpg', cached: false },
      ]),
    )

    const loader: FrameLoader = () => {
      activeCount += 1
      peakCount = Math.max(peakCount, activeCount)
      return new Promise<DecodedFrame>((resolve) => {
        resolvers.push(() => {
          activeCount -= 1
          resolve(makeFakeFrame(1))
        })
      })
    }

    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'jm',
        sourceId: '99999',
        pages: [1, 2, 3, 4, 5, 6],
        initialPage: 1,
        pageRecords,
        reducedMotion: true,
        frameLoader: loader,
      }),
    )

    expect(state.hasUncachedRemotePages.value).toBe(true)
    expect(peakCount).toBeLessThanOrEqual(2)
    expect(resolvers.length).toBe(2)

    resolvers.shift()?.()
    await flushAsync()
    expect(peakCount).toBeLessThanOrEqual(2)
    app.unmount()
  })

  it('pauses active playback on stepFrame and commits target page', async () => {
    createFakeRaf()
    const onCommitPage = vi.fn<(page: number) => void>()
    const loader: FrameLoader = async (url) => makeFakeFrame(url.length)

    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'local',
        sourceId: 'step-clip',
        pages: [1, 2, 3],
        initialPage: 1,
        reducedMotion: false,
        onCommitPage,
        frameLoader: loader,
      }),
    )

    await flushAsync()
    expect(state.playing.value).toBe(true)

    state.stepFrame(1)
    expect(state.playing.value).toBe(false)
    expect(state.currentPage.value).toBe(2)
    expect(onCommitPage).toHaveBeenCalledWith(2)

    app.unmount()
  })

  it('enforces pixel budget on huge strip images so prefetch stops and does not OOM', async () => {
    createFakeRaf()
    const loadedPages: number[] = []
    const closeByPage = new Map<number, ReturnType<typeof vi.fn<() => void>>>()
    const pages = [1, 2, 3, 4, 5, 6, 7, 8]
    const pageRecords = new Map<number, PageRecord>(
      pages.map((page) => [
        page,
        { index: page, file: `${page}.jpg`, ext: '.jpg', cached: true, w: 2000, h: 10000 },
      ]),
    )
    const loader: FrameLoader = async (url) => {
      const match = /\/pages\/(\d+)\//.exec(url)
      const pageNum = match ? Number(match[1]) : 0
      loadedPages.push(pageNum)
      const closeSpy = vi.fn<() => void>()
      closeByPage.set(pageNum, closeSpy)
      return {
        source: { id: pageNum } as unknown as CanvasImageSource,
        width: 2000,
        height: 10000, // 20M pixels per frame
        close: closeSpy,
      }
    }

    // 1. With known page dimensions (w/h): strictly limits from T=0 to essential current + next frame
    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'local',
        sourceId: 'huge-strip',
        pages,
        pageRecords,
        initialPage: 1,
        reducedMotion: false,
        maxCachedPixels: 30_000_000,
        frameLoader: loader,
      }),
    )

    await flushAsync()
    expect(loadedPages).toEqual([1, 2])
    expect(state.playing.value).toBe(true)
    expect(state.buffering.value).toBe(false)
    app.unmount()

    // 2. Without metadata dimensions: initial burst trims overflow bitmaps immediately and halts pages 6..8
    loadedPages.length = 0
    closeByPage.clear()
    const [fallbackState, fallbackApp] = withSetup(() =>
      useFramePlayback({
        source: 'local',
        sourceId: 'huge-strip-no-meta',
        pages,
        initialPage: 1,
        reducedMotion: false,
        maxCachedPixels: 30_000_000,
        frameLoader: loader,
      }),
    )

    await flushAsync()
    expect(loadedPages).not.toContain(6)
    expect(closeByPage.get(5)).toHaveBeenCalledTimes(1)
    expect(fallbackState.playing.value).toBe(true)
    fallbackApp.unmount()
  })

  it('immediately stops playback, closes bitmaps, and suppresses commits on session reset', async () => {
    createFakeRaf()
    const onCommitPage = vi.fn<(page: number) => void>()
    const closeSpy = vi.fn<() => void>()
    const loader: FrameLoader = async () => makeFakeFrame(1, closeSpy)

    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'jm',
        sourceId: 'private-book',
        pages: [1, 2, 3],
        initialPage: 1,
        reducedMotion: false,
        onCommitPage,
        frameLoader: loader,
      }),
    )

    await flushAsync()
    expect(state.playing.value).toBe(true)
    expect(state.activeFrame.value).not.toBeNull()

    notifySessionReset()
    expect(state.playing.value).toBe(false)
    expect(state.activeFrame.value).toBeNull()
    expect(closeSpy).toHaveBeenCalled()

    app.unmount()
    expect(onCommitPage).not.toHaveBeenCalled()
  })

  it('only loads target frame while scrubbing and resumes forward prefetch on endScrub', async () => {
    createFakeRaf()
    const loadedPages: number[] = []
    const loader: FrameLoader = async (url) => {
      const match = /\/pages\/(\d+)\//.exec(url)
      const pageNum = match ? Number(match[1]) : 0
      loadedPages.push(pageNum)
      return makeFakeFrame(pageNum)
    }
    const onCommitPage = vi.fn<(page: number) => void>()

    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'local',
        sourceId: 'scrub-clip',
        pages: Array.from({ length: 40 }, (_, idx) => idx + 1),
        initialPage: 1,
        reducedMotion: true,
        onCommitPage,
        frameLoader: loader,
      }),
    )

    await flushAsync()
    loadedPages.length = 0

    // Scrub to frame 30 (outside initial 1..21 buffer) -> only page 30 requested, not committed yet
    state.scrubToIndex(29)
    await flushAsync()
    expect(loadedPages).toEqual([30])
    expect(onCommitPage).not.toHaveBeenCalled()

    // Release scrubber -> commits page 30 and starts prefetching subsequent frames
    state.endScrub()
    await flushAsync()
    expect(onCommitPage).toHaveBeenCalledWith(30)
    expect(loadedPages).toContain(31)

    app.unmount()
  })

  it('commits current page on scope dispose if still playing when leaving abruptly', async () => {
    const raf = createFakeRaf()
    const onCommitPage = vi.fn<(page: number) => void>()
    const loader: FrameLoader = async (url) => makeFakeFrame(url.length)

    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'local',
        sourceId: 'abrupt-leave',
        pages: [1, 2, 3, 4],
        initialPage: 1,
        reducedMotion: false,
        onCommitPage,
        frameLoader: loader,
      }),
    )

    await flushAsync()
    state.setFps(8)
    raf.step(16)
    raf.step(130)
    expect(state.currentPage.value).toBe(2)
    expect(onCommitPage).not.toHaveBeenCalled()

    app.unmount()
    expect(onCommitPage).toHaveBeenCalledWith(2)
  })

  it('does not deadlock warmup on 4K frames when cached pixels are below budget but next warmup frame would exceed budget', async () => {
    const raf = createFakeRaf()
    const pages = [1, 2, 3, 4, 5, 6, 7, 8]
    // 3840x2160 = 8,294,400 px per frame -> 5 frames = 41.47M (< 48M), 6th frame would be 49.77M (> 48M)
    const pageRecords = new Map<number, PageRecord>(
      pages.map((page) => [
        page,
        { index: page, file: `${page}.jpg`, ext: '.jpg', cached: true, w: 3840, h: 2160 },
      ]),
    )
    const loadedPages: number[] = []
    const loader: FrameLoader = async (url) => {
      const match = /\/pages\/(\d+)\//.exec(url)
      const pageNum = match ? Number(match[1]) : 0
      loadedPages.push(pageNum)
      return {
        source: { id: pageNum } as unknown as CanvasImageSource,
        width: 3840,
        height: 2160,
      }
    }

    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'local',
        sourceId: '4k-frames',
        pages,
        pageRecords,
        initialPage: 1,
        reducedMotion: false,
        maxCachedPixels: 48_000_000,
        frameLoader: loader,
      }),
    )

    await flushAsync()
    // Switch to high FPS (8 > 4) so warmup target is 6 frames while budget caps cache at 5 frames
    state.setFps(8)
    state.pause(false)
    state.play()
    await flushAsync()
    expect(loadedPages).toEqual([1, 2, 3, 4, 5])
    expect(state.playing.value).toBe(true)
    expect(state.buffering.value).toBe(false)

    raf.step(16)
    raf.step(130)
    expect(state.currentPage.value).toBe(2)

    app.unmount()
  })

  it('preserves active inflight entry when an older aborted request settles later for the same frame', async () => {
    createFakeRaf()
    const deferred: Array<{
      page: number
      signal: AbortSignal
      resolve: (frame: DecodedFrame) => void
      reject: (err: unknown) => void
    }> = []
    const page2Requests: AbortSignal[] = []

    const loader: FrameLoader = (url, signal) => {
      const match = /\/pages\/(\d+)\//.exec(url)
      const page = match ? Number(match[1]) : 0
      if (page === 2) {
        page2Requests.push(signal)
      }
      return new Promise<DecodedFrame>((resolve, reject) => {
        deferred.push({ page, signal, resolve, reject })
      })
    }

    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'local',
        sourceId: 'race-clip',
        pages: [1, 2, 3, 4],
        initialPage: 1,
        reducedMotion: true,
        frameLoader: loader,
      }),
    )

    // Scrub to 2 -> launches request A for page 2
    state.scrubToIndex(1)
    expect(page2Requests).toHaveLength(1)
    const reqA = deferred.find((item) => item.page === 2 && item.signal === page2Requests[0])!

    // Scrub to 3 (aborts A, removes A from inflightMap) then immediately back to 2 (launches request B)
    state.scrubToIndex(2)
    expect(reqA.signal.aborted).toBe(true)
    state.scrubToIndex(1)
    expect(page2Requests).toHaveLength(2)

    // Late rejection of aborted request A MUST NOT remove active request B or trigger a duplicate request C
    reqA.reject(new DOMException('Aborted', 'AbortError'))
    await flushAsync()
    state.scrubToIndex(1)
    expect(page2Requests).toHaveLength(2)

    app.unmount()
  })

  it('does not reset playback position when pages array reference refreshes with identical scope, and reloads on pageCacheVersion change', async () => {
    const raf = createFakeRaf()
    const pagesRef = ref([1, 2, 3, 4])
    const versionRef = ref('v1')
    const loadedUrls: string[] = []
    const loader: FrameLoader = async (url) => {
      loadedUrls.push(url)
      return makeFakeFrame(loadedUrls.length)
    }

    const [state, app] = withSetup(() =>
      useFramePlayback({
        source: 'local',
        sourceId: 'stable-scope',
        pages: pagesRef,
        initialPage: 1,
        pageCacheVersion: versionRef,
        reducedMotion: false,
        frameLoader: loader,
      }),
    )

    await flushAsync()
    state.setFps(8)
    raf.step(16)
    raf.step(130)
    expect(state.currentPage.value).toBe(2)

    // Unrelated detail refresh returns a new array instance with the same pages -> must keep currentPage & playing
    loadedUrls.length = 0
    pagesRef.value = [1, 2, 3, 4]
    await flushAsync()
    expect(state.currentPage.value).toBe(2)
    expect(state.playing.value).toBe(true)
    expect(loadedUrls).toHaveLength(0)

    // Cache version bump clears buffers and reloads while keeping current frame 2
    versionRef.value = 'v2'
    await flushAsync()
    expect(state.currentPage.value).toBe(2)
    expect(loadedUrls.some((url) => url.includes('v=v2'))).toBe(true)

    app.unmount()
  })

  it('triggers global unauthorized hook on HTTP 401 and reuses downloaded blob via ObjectURL on createImageBitmap failure', async () => {
    const unauthorizedSpy = vi.fn<() => void>()
    const stopUnauth = onUnauthorized(unauthorizedSpy)
    const originalCreateImageBitmap = globalThis.createImageBitmap
    const originalFetch = globalThis.fetch

    try {
      const failingCreateImageBitmap = vi.fn<() => Promise<ImageBitmap>>(async () => {
        throw new Error('decode unsupported')
      })
      globalThis.createImageBitmap = failingCreateImageBitmap as unknown as typeof createImageBitmap
      const fetchSpy = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(
          new Response(new Blob(['img'], { type: 'image/webp' }), { status: 200 }),
        )
      globalThis.fetch = fetchSpy

      // 1. HTTP 401 notifies global unauthorized listeners (which trigger onSessionReset)
      const controller1 = new AbortController()
      await expect(
        defaultFrameLoader('/api/library/local/s/pages/1/file.webp', controller1.signal),
      ).rejects.toThrow('HTTP 401')
      expect(unauthorizedSpy).toHaveBeenCalledTimes(1)

      // 2. createImageBitmap failure falls back to HTMLImageElement with ObjectURL (no second fetch)
      const createObjectUrlSpy = vi
        .spyOn(URL, 'createObjectURL')
        .mockReturnValue('blob:mock-frame-1')
      const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
      const originalImage = globalThis.Image
      class MockImage {
        decoding = 'async'
        naturalWidth = 800
        naturalHeight = 600
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        private _src = ''
        get src() {
          return this._src
        }
        set src(value: string) {
          this._src = value
          if (value) {
            queueMicrotask(() => this.onload?.())
          }
        }
        decode() {
          return Promise.resolve()
        }
      }
      globalThis.Image = MockImage as unknown as typeof Image

      try {
        const controller2 = new AbortController()
        const decoded = await defaultFrameLoader(
          '/api/library/local/s/pages/2/file.webp',
          controller2.signal,
        )
        expect(fetchSpy).toHaveBeenCalledTimes(2)
        expect(createObjectUrlSpy).toHaveBeenCalledTimes(1)
        expect((decoded.source as unknown as { src: string }).src).toBe('blob:mock-frame-1')
        expect(decoded.width).toBe(800)
        decoded.close?.()
        expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-frame-1')
      } finally {
        globalThis.Image = originalImage
      }
    } finally {
      stopUnauth()
      globalThis.createImageBitmap = originalCreateImageBitmap
      globalThis.fetch = originalFetch
    }
  })
})

describe('Reader mutual exclusion with framePlaybackOpen', () => {
  it('suspends useAutoTurn and yields useReaderKeyboard while framePlaybackOpen is true', async () => {
    vi.useFakeTimers()
    const framePlaybackOpen = ref(false)
    const onAdvance = vi.fn<() => void>()
    const nextGroup = vi.fn<(behavior?: ScrollBehavior) => void>()
    const backToDetail = vi.fn<() => void>()

    const [controls, app] = withSetup(() => {
      const autoTurn = useAutoTurn({
        settings: {
          ...DEFAULT_SETTINGS,
          mode: 'vertical-paged',
          autoTurn: true,
          autoTurnInterval: 3,
        },
        currentGroupIndex: 0,
        lastGroupIndex: 5,
        settingsOpen: false,
        framePlaybackOpen,
        onAdvance,
      })
      const keyboard = useReaderKeyboard({
        settingsOpen: ref(false),
        framePlaybackOpen,
        settings: { ...DEFAULT_SETTINGS },
        total: ref(10) as unknown as import('vue').ComputedRef<number>,
        goToPage: vi.fn<(page: number) => void>(),
        prevGroup: vi.fn<(behavior?: ScrollBehavior) => void>(),
        nextGroup,
        goNextChapter: vi.fn<() => void>(),
        goPrevChapter: vi.fn<() => void>(),
        backToDetail,
      })
      return { autoTurn, keyboard }
    })

    framePlaybackOpen.value = true
    await nextTick()
    expect(controls.autoTurn.canAutoTurnRun()).toBe(false)

    vi.advanceTimersByTime(5000)
    expect(onAdvance).not.toHaveBeenCalled()

    // Main reader keyboard ignores Space and Escape while frame player is open
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', cancelable: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(nextGroup).not.toHaveBeenCalled()
    expect(backToDetail).not.toHaveBeenCalled()

    app.unmount()
  })
})
