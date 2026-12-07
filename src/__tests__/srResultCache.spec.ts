import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { notifySessionReset } from '@/api/core/http'
import {
  SR_MODEL_URL,
  SR_RESULT_CACHE_COARSE_MAX_BYTES,
  SR_RESULT_CACHE_COARSE_MAX_ENTRIES,
  SR_RESULT_CACHE_DESKTOP_MAX_BYTES,
  SR_RESULT_CACHE_DESKTOP_MAX_ENTRIES,
  buildSrImageIdentity,
  buildSrResultCacheKey,
  clearSrResultCache,
  findCoveringSrCachedResult,
  getSrResultCacheStats,
  normalizeSrImageUrl,
  putSrCachedResult,
} from '@/utils/srResultCache'

function makeBlob(byteLength: number, type = 'image/webp'): Blob {
  return new Blob([new Uint8Array(byteLength)], { type })
}

const originalMatchMediaDesc = Object.getOwnPropertyDescriptor(window, 'matchMedia')

function mockCoarsePointer(matches: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    value: vi.fn<(query: string) => MediaQueryList>(
      (query: string) =>
        ({
          matches: query === '(pointer: coarse)' ? matches : false,
          media: query,
          onchange: null,
          addListener: vi.fn<() => void>(),
          removeListener: vi.fn<() => void>(),
          addEventListener: vi.fn<() => void>(),
          removeEventListener: vi.fn<() => void>(),
          dispatchEvent: vi.fn<() => boolean>(() => false),
        }) as unknown as MediaQueryList,
    ),
    configurable: true,
    writable: true,
  })
}

function restoreMatchMedia(): void {
  if (originalMatchMediaDesc) {
    Object.defineProperty(window, 'matchMedia', originalMatchMediaDesc)
  } else {
    delete (window as { matchMedia?: unknown }).matchMedia
  }
}

describe('srResultCache bounded compressed Blob LRU', () => {
  beforeEach(() => {
    clearSrResultCache()
    mockCoarsePointer(false)
  })

  afterEach(() => {
    clearSrResultCache()
    restoreMatchMedia()
    vi.restoreAllMocks()
  })

  it('normalizes page URLs by stripping transient retry params while preserving ?v= and data/blob schemes', () => {
    expect(normalizeSrImageUrl('')).toBe('')
    expect(normalizeSrImageUrl('/api/library/jm/123/pages/1?v=7&retry=2')).toBe(
      '/api/library/jm/123/pages/1?v=7',
    )
    expect(normalizeSrImageUrl('/api/library/jm/123/pages/1?retry=3')).toBe(
      '/api/library/jm/123/pages/1',
    )
    expect(normalizeSrImageUrl('https://shelf.local/api/library/jm/123/pages/1?retry=1&v=9')).toBe(
      'https://shelf.local/api/library/jm/123/pages/1?v=9',
    )
    expect(normalizeSrImageUrl('blob:https://shelf.local/abc-123')).toBe(
      'blob:https://shelf.local/abc-123',
    )
    expect(normalizeSrImageUrl('data:image/webp;base64,AAAA')).toBe('data:image/webp;base64,AAAA')

    const img = {
      currentSrc: 'https://shelf.local/api/library/jm/123/pages/1?v=4&retry=2',
      src: '/fallback',
      naturalWidth: 708,
      naturalHeight: 1000,
    }
    const imageIdentity = buildSrImageIdentity(img)
    expect(imageIdentity).toBe('https://shelf.local/api/library/jm/123/pages/1?v=4|708x1000')

    const key = buildSrResultCacheKey({
      sessionIdentity: 'admin:curator',
      imageIdentity,
      mode: 'full-page',
      coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
      modelUrl: '/assets/model-abc.onnx',
    })
    expect(key).toBe(
      'admin:curator|https://shelf.local/api/library/jm/123/pages/1?v=4|708x1000|full-page|0,0,1,1|/assets/model-abc.onnx',
    )
  })

  it('enforces desktop and coarse-pointer dual LRU limits, refreshes recency on hit, and rejects invalid writes', () => {
    const fullCoverage = { sx: 0, sy: 0, sw: 1, sh: 1 }
    const subRect = { sx: 0.1, sy: 0.1, sw: 0.4, sh: 0.4 }

    // Rejects unauthorized session, empty blob, and single blob exceeding budget
    expect(
      putSrCachedResult({
        key: 'unauth-key',
        sessionIdentity: 'unauthorized',
        imageIdentity: '/page/1|708x1000',
        mode: 'full-page',
        coverageNorm: fullCoverage,
        blob: makeBlob(1024),
      }),
    ).toBe(false)
    expect(
      putSrCachedResult({
        key: 'empty-key',
        sessionIdentity: 'admin:curator',
        imageIdentity: '/page/1|708x1000',
        mode: 'full-page',
        coverageNorm: fullCoverage,
        blob: makeBlob(0),
      }),
    ).toBe(false)
    expect(
      putSrCachedResult({
        key: 'huge-key',
        sessionIdentity: 'admin:curator',
        imageIdentity: '/page/1|708x1000',
        mode: 'full-page',
        coverageNorm: fullCoverage,
        blob: makeBlob(SR_RESULT_CACHE_DESKTOP_MAX_BYTES + 1),
      }),
    ).toBe(false)
    expect(getSrResultCacheStats()).toEqual({ entries: 0, totalBytes: 0 })

    // Desktop entry-count LRU + touch on hit
    for (let i = 0; i < SR_RESULT_CACHE_DESKTOP_MAX_ENTRIES; i++) {
      const imageIdentity = `/page/${i}|708x1000`
      const key = buildSrResultCacheKey({
        sessionIdentity: 'admin:curator',
        imageIdentity,
        mode: 'full-page',
        coverageNorm: fullCoverage,
      })
      expect(
        putSrCachedResult({
          key,
          sessionIdentity: 'admin:curator',
          imageIdentity,
          mode: 'full-page',
          coverageNorm: fullCoverage,
          blob: makeBlob(1024),
        }),
      ).toBe(true)
    }

    // Touch page 0 so page 1 becomes the oldest entry
    const touched = findCoveringSrCachedResult({
      sessionIdentity: 'admin:curator',
      imageIdentity: '/page/0|708x1000',
      srcRect: subRect,
    })
    expect(touched?.imageIdentity).toBe('/page/0|708x1000')

    // Adding 17th entry must evict page 1 while retaining page 0 and page 16
    const extraIdentity = '/page/16|708x1000'
    putSrCachedResult({
      key: buildSrResultCacheKey({
        sessionIdentity: 'admin:curator',
        imageIdentity: extraIdentity,
        mode: 'full-page',
        coverageNorm: fullCoverage,
      }),
      sessionIdentity: 'admin:curator',
      imageIdentity: extraIdentity,
      mode: 'full-page',
      coverageNorm: fullCoverage,
      blob: makeBlob(1024),
    })

    expect(getSrResultCacheStats()).toEqual({
      entries: SR_RESULT_CACHE_DESKTOP_MAX_ENTRIES,
      totalBytes: SR_RESULT_CACHE_DESKTOP_MAX_ENTRIES * 1024,
    })
    expect(
      findCoveringSrCachedResult({
        sessionIdentity: 'admin:curator',
        imageIdentity: '/page/1|708x1000',
        srcRect: subRect,
      }),
    ).toBeNull()
    expect(
      findCoveringSrCachedResult({
        sessionIdentity: 'admin:curator',
        imageIdentity: '/page/0|708x1000',
        srcRect: subRect,
      }),
    ).not.toBeNull()

    // Desktop byte cap (24 MiB): 3 x 10 MiB evicts oldest down to 20 MiB
    clearSrResultCache()
    const tenMib = 10 * 1024 * 1024
    for (let i = 0; i < 3; i++) {
      const imageIdentity = `/big/${i}|1400x2000`
      putSrCachedResult({
        key: buildSrResultCacheKey({
          sessionIdentity: 'admin:curator',
          imageIdentity,
          mode: 'full-page',
          coverageNorm: fullCoverage,
        }),
        sessionIdentity: 'admin:curator',
        imageIdentity,
        mode: 'full-page',
        coverageNorm: fullCoverage,
        blob: makeBlob(tenMib),
      })
    }
    expect(getSrResultCacheStats()).toEqual({ entries: 2, totalBytes: tenMib * 2 })
    expect(
      findCoveringSrCachedResult({
        sessionIdentity: 'admin:curator',
        imageIdentity: '/big/0|1400x2000',
        srcRect: subRect,
      }),
    ).toBeNull()

    // Coarse-pointer mobile limits: 6 entries / 10 MiB
    clearSrResultCache()
    mockCoarsePointer(true)
    for (let i = 0; i < SR_RESULT_CACHE_COARSE_MAX_ENTRIES + 2; i++) {
      const imageIdentity = `/mobile/${i}|708x1000`
      putSrCachedResult({
        key: buildSrResultCacheKey({
          sessionIdentity: 'admin:curator',
          imageIdentity,
          mode: 'full-page',
          coverageNorm: fullCoverage,
        }),
        sessionIdentity: 'admin:curator',
        imageIdentity,
        mode: 'full-page',
        coverageNorm: fullCoverage,
        blob: makeBlob(512),
      })
    }
    expect(getSrResultCacheStats()).toEqual({
      entries: SR_RESULT_CACHE_COARSE_MAX_ENTRIES,
      totalBytes: SR_RESULT_CACHE_COARSE_MAX_ENTRIES * 512,
    })

    clearSrResultCache()
    const sixMib = 6 * 1024 * 1024
    putSrCachedResult({
      key: 'mobile-big-1',
      sessionIdentity: 'admin:curator',
      imageIdentity: '/mobile-big/1|708x1000',
      mode: 'full-page',
      coverageNorm: fullCoverage,
      blob: makeBlob(sixMib),
    })
    putSrCachedResult({
      key: 'mobile-big-2',
      sessionIdentity: 'admin:curator',
      imageIdentity: '/mobile-big/2|708x1000',
      mode: 'full-page',
      coverageNorm: fullCoverage,
      blob: makeBlob(sixMib),
    })
    expect(getSrResultCacheStats().totalBytes).toBeLessThanOrEqual(SR_RESULT_CACHE_COARSE_MAX_BYTES)
    expect(getSrResultCacheStats()).toEqual({ entries: 1, totalBytes: sixMib })
  })

  it('isolates lookups by sessionIdentity and modelUrl, checks coverage, and prefers full-page over viewport-crop', () => {
    const imageIdentity = '/api/library/jm/123/pages/2|800x1200'
    const cropCov = { sx: 0.1, sy: 0.1, sw: 0.5, sh: 0.5 }
    const fullCov = { sx: 0, sy: 0, sw: 1, sh: 1 }
    const cropBlob = makeBlob(2048)
    const fullBlob = makeBlob(4096)

    putSrCachedResult({
      key: buildSrResultCacheKey({
        sessionIdentity: 'admin:curator',
        imageIdentity,
        mode: 'viewport-crop',
        coverageNorm: cropCov,
        modelUrl: SR_MODEL_URL,
      }),
      sessionIdentity: 'admin:curator',
      imageIdentity,
      mode: 'viewport-crop',
      coverageNorm: cropCov,
      modelUrl: SR_MODEL_URL,
      blob: cropBlob,
    })

    // Viewport outside crop coverage misses
    expect(
      findCoveringSrCachedResult({
        sessionIdentity: 'admin:curator',
        imageIdentity,
        srcRect: { sx: 0.65, sy: 0.65, sw: 0.3, sh: 0.3 },
      }),
    ).toBeNull()

    // Viewport inside crop coverage hits crop entry
    expect(
      findCoveringSrCachedResult({
        sessionIdentity: 'admin:curator',
        imageIdentity,
        srcRect: { sx: 0.2, sy: 0.2, sw: 0.2, sh: 0.2 },
      })?.blob,
    ).toBe(cropBlob)

    // Adding a full-page entry makes future queries prefer full-page over viewport-crop
    putSrCachedResult({
      key: buildSrResultCacheKey({
        sessionIdentity: 'admin:curator',
        imageIdentity,
        mode: 'full-page',
        coverageNorm: fullCov,
        modelUrl: SR_MODEL_URL,
      }),
      sessionIdentity: 'admin:curator',
      imageIdentity,
      mode: 'full-page',
      coverageNorm: fullCov,
      modelUrl: SR_MODEL_URL,
      blob: fullBlob,
    })

    const preferred = findCoveringSrCachedResult({
      sessionIdentity: 'admin:curator',
      imageIdentity,
      srcRect: { sx: 0.2, sy: 0.2, sw: 0.2, sh: 0.2 },
    })
    expect(preferred?.mode).toBe('full-page')
    expect(preferred?.blob).toBe(fullBlob)

    // Strict isolation across sessions and model versions
    expect(
      findCoveringSrCachedResult({
        sessionIdentity: 'guest:g1',
        imageIdentity,
        srcRect: { sx: 0.2, sy: 0.2, sw: 0.2, sh: 0.2 },
      }),
    ).toBeNull()
    expect(
      findCoveringSrCachedResult({
        sessionIdentity: 'admin:curator',
        imageIdentity,
        srcRect: { sx: 0.2, sy: 0.2, sw: 0.2, sh: 0.2 },
        modelUrl: '/assets/other-model-hash.onnx',
      }),
    ).toBeNull()
  })

  it('synchronously purges all cached Blobs when notifySessionReset() fires', () => {
    putSrCachedResult({
      key: 'k1',
      sessionIdentity: 'admin:curator',
      imageIdentity: '/page/1|708x1000',
      mode: 'full-page',
      coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
      blob: makeBlob(2048),
    })
    putSrCachedResult({
      key: 'k2',
      sessionIdentity: 'admin:curator',
      imageIdentity: '/page/2|708x1000',
      mode: 'full-page',
      coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
      blob: makeBlob(3072),
    })
    expect(getSrResultCacheStats()).toEqual({ entries: 2, totalBytes: 5120 })

    notifySessionReset()

    expect(getSrResultCacheStats()).toEqual({ entries: 0, totalBytes: 0 })
  })
})
