import { describe, it, expect, vi } from 'vite-plus/test'
import { useOfflineStorage, MANGA_COVER_MAX_BUDGET } from '@/composables/useOfflineStorage'
import { formatBytes } from '@/utils/format'

describe('useOfflineStorage composable', () => {
  it('formats bytes into human readable representations', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(-10)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(1024 * 1024 * 3.4)).toBe('3.4 MB')
    expect(formatBytes(1024 * 1024 * 1024 * 4.5)).toBe('4.5 GB')
  })

  it('provides reactive storage state and estimate properties', () => {
    const storage = useOfflineStorage()
    expect(typeof storage.usage.value).toBe('number')
    expect(typeof storage.quota.value).toBe('number')
    expect(storage.clearing.value).toBe(false)
    expect(typeof storage.badgeText.value).toBe('string')
  })

  it('computes correct percentage and formatted values', () => {
    const storage = useOfflineStorage()
    storage.quota.value = 1000
    storage.usage.value = 250
    expect(storage.percentage.value).toBe(25)
    expect(storage.usageFormatted.value).toBe('250 B')
    expect(storage.quotaFormatted.value).toBe('1000 B')
  })

  it('handles empty quota without NaN or infinity', () => {
    const storage = useOfflineStorage()
    storage.quota.value = 0
    storage.usage.value = 100
    expect(storage.percentage.value).toBe(0)
  })

  it('provides unambiguous device badge text and handles environment status', () => {
    const storage = useOfflineStorage()
    storage.usage.value = 0
    expect(storage.badgeText.value).toBe('离线存储')

    storage.usage.value = 1024 * 1024 * 8.5
    expect(storage.badgeText.value).toBe('离线存储')

    // In jsdom environment without serviceWorker/caches, it correctly detects unsupported
    expect(storage.environmentStatus.value).toBe('unsupported')
  })

  it('provides reactive coreAssetBytes and accurate formatted string', () => {
    const storage = useOfflineStorage()
    storage.coreAssetBytes.value = 950 * 1024
    expect(storage.coreAssetBytesFormatted.value).toBe('950 KB')

    storage.coreAssetBytes.value = 1024 * 1024 * 1.2
    expect(storage.coreAssetBytesFormatted.value).toBe('1.2 MB')
  })

  it('accurately attributes physical storage to manga images without polluting core assets', async () => {
    const storage = useOfflineStorage()

    // 模拟真实浏览器 CacheStorage 与 estimate
    const mockPrecache = {
      keys: async () => [new Request('http://localhost/assets/app.js')],
      match: async () => ({
        headers: new Headers({ 'content-length': String(1024 * 1024) }), // 1 MB
      }),
    }

    const mockMangaCache = {
      keys: async () =>
        Array.from({ length: 497 }, (_, i) => new Request(`http://localhost/api/pages/${i}`)),
      match: async () => ({
        headers: new Headers({ 'content-length': String(200 * 1024) }),
      }),
    }

    const originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage')
    const originalCaches = globalThis.caches

    try {
      Object.defineProperty(navigator, 'storage', {
        value: {
          estimate: () =>
            Promise.resolve({
              quota: 10 * 1024 * 1024 * 1024,
              usage: 87 * 1024 * 1024, // 87 MB
              usageDetails: {
                caches: 86 * 1024 * 1024, // 86 MB CacheStorage
              },
            }),
        },
        configurable: true,
      })

      const cachesMap = new Map<string, unknown>([
        ['workbox-precache-v2-http://localhost/', mockPrecache],
        ['manga-images-covers-cache', mockMangaCache],
      ])

      Object.defineProperty(globalThis, 'caches', {
        value: {
          keys: () => Promise.resolve(Array.from(cachesMap.keys())),
          open: (name: string) => Promise.resolve(cachesMap.get(name)),
          delete: (name: string) => Promise.resolve(cachesMap.delete(name)),
        },
        configurable: true,
      })

      await storage.refreshEstimate()

      // 核心资产必须独立且真实反映 Precache (~1 MB)，绝不被封面反向污染
      expect(storage.coreAssetBytes.value).toBe(1024 * 1024)
      expect(storage.coreAssetBytesFormatted.value).toBe('1.0 MB')

      // 漫画封面必须正确统计为 497 张，且真实占用对齐为 86 MB - 1 MB = 85 MB
      expect(storage.mangaCoverCount.value).toBe(497)
      expect(storage.mangaImageBytes.value).toBe(85 * 1024 * 1024)
      expect(storage.mangaImageBytesFormatted.value).toBe('85 MB')
    } finally {
      if (originalStorageDescriptor) {
        Object.defineProperty(navigator, 'storage', originalStorageDescriptor)
      }
      if (originalCaches) {
        Object.defineProperty(globalThis, 'caches', {
          value: originalCaches,
          configurable: true,
        })
      }
    }
  })

  it('prevents re-entrant clearing operations when clearing is active', async () => {
    const storage = useOfflineStorage()
    storage.clearing.value = true
    const clearResult = await storage.clearImageCache()
    expect(clearResult).toEqual({ freedBytes: 0, freedCount: 0 })

    const resetResult = await storage.resetAllStorage()
    expect(resetResult).toBe(0)
    storage.clearing.value = false
  })

  it('exports correct cover budget constant of 1,000 images', () => {
    expect(MANGA_COVER_MAX_BUDGET).toBe(1000)
  })

  it('silently removes legacy manga-images-cache and tracks cover counts on refreshEstimate', async () => {
    const storage = useOfflineStorage()

    const deletedCaches: string[] = []

    const mockCoverCache = {
      keys: async () =>
        Array.from({ length: 42 }, (_, i) => new Request(`http://localhost/api/covers/${i}`)),
      match: async () => null,
    }

    const originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage')
    const originalCaches = globalThis.caches

    try {
      Object.defineProperty(navigator, 'storage', {
        value: {
          estimate: () =>
            Promise.resolve({
              quota: 10 * 1024 * 1024 * 1024,
              usage: 200 * 1024 * 1024,
            }),
        },
        configurable: true,
      })

      const cachesMap = new Map<string, unknown>([
        ['manga-images-cache', {}],
        ['manga-images-covers-cache', mockCoverCache],
      ])

      Object.defineProperty(globalThis, 'caches', {
        value: {
          keys: () => Promise.resolve(Array.from(cachesMap.keys())),
          open: (name: string) => Promise.resolve(cachesMap.get(name)),
          delete: (name: string) => {
            deletedCaches.push(name)
            return Promise.resolve(cachesMap.delete(name))
          },
        },
        configurable: true,
      })

      await storage.refreshEstimate()

      // Legacy manga-images-cache must be silently deleted
      expect(deletedCaches).toContain('manga-images-cache')

      // Covers count must be accurately tracked
      expect(storage.mangaCoverCount.value).toBe(42)
      expect(storage.budgetPercentage.value).toBe((42 / 1000) * 100)
    } finally {
      if (originalStorageDescriptor) {
        Object.defineProperty(navigator, 'storage', originalStorageDescriptor)
      }
      if (originalCaches) {
        Object.defineProperty(globalThis, 'caches', {
          value: originalCaches,
          configurable: true,
        })
      }
    }
  })

  it('clears image caches and wipes workbox-expiration in indexedDB while preserving metadata db', async () => {
    const storage = useOfflineStorage()
    storage.mangaCoverCount.value = 100
    storage.mangaImageBytes.value = 10 * 1024 * 1024

    const deletedCaches: string[] = []
    const originalCaches = globalThis.caches
    const originalIndexedDB = globalThis.indexedDB

    const deletedDbs: string[] = []
    const mockIndexedDB = {
      databases: async () => [
        { name: 'workbox-expiration' },
        { name: 'comic-shelf-meta' },
        { name: 'manga-cache-db' },
      ],
      open: () => {
        const req: {
          result?: {
            objectStoreNames: string[]
            transaction: () => {
              objectStore: () => { clear: () => void }
              oncomplete: (() => void) | null
              onerror: (() => void) | null
              onabort: (() => void) | null
            }
            close: () => void
          }
          onsuccess: (() => void) | null
          onerror: (() => void) | null
          onblocked: (() => void) | null
        } = {
          onsuccess: null,
          onerror: null,
          onblocked: null,
        }
        setTimeout(() => {
          req.result = {
            objectStoreNames: ['cache-entries'],
            transaction: () => {
              const tx = {
                objectStore: () => ({ clear: () => {} }),
                oncomplete: null as (() => void) | null,
                onerror: null,
                onabort: null,
              }
              setTimeout(() => {
                tx.oncomplete?.()
              }, 0)
              return tx
            },
            close: () => {},
          }
          req.onsuccess?.()
        }, 0)
        return req
      },
      deleteDatabase: (name: string) => {
        deletedDbs.push(name)
      },
    }

    const activeCaches = new Set(['manga-images-cache', 'manga-images-covers-cache', 'app-shell'])
    try {
      Object.defineProperty(globalThis, 'caches', {
        value: {
          keys: () => Promise.resolve(Array.from(activeCaches)),
          delete: (name: string) => {
            deletedCaches.push(name)
            activeCaches.delete(name)
            return Promise.resolve(true)
          },
        },
        configurable: true,
      })
      Object.defineProperty(globalThis, 'indexedDB', {
        value: mockIndexedDB,
        configurable: true,
      })

      const res = await storage.clearImageCache()
      expect(res.freedCount).toBe(100)
      expect(deletedCaches).toEqual(['manga-images-cache', 'manga-images-covers-cache'])
      expect(storage.mangaCoverCount.value).toBe(0)
      expect(storage.mangaImageBytes.value).toBe(0)

      // 验证：清除了 workbox-expiration 与 manga 相关库，但严格保护了 comic-shelf-meta
      expect(deletedDbs).toContain('workbox-expiration')
      expect(deletedDbs).toContain('manga-cache-db')
      expect(deletedDbs).not.toContain('comic-shelf-meta')
    } finally {
      if (originalCaches) {
        Object.defineProperty(globalThis, 'caches', {
          value: originalCaches,
          configurable: true,
        })
      }
      if (originalIndexedDB) {
        Object.defineProperty(globalThis, 'indexedDB', {
          value: originalIndexedDB,
          configurable: true,
        })
      }
    }
  })

  it('still resets counters and refreshes estimate in resetAllStorage when one browser API rejects', async () => {
    const storage = useOfflineStorage()
    storage.mangaCoverCount.value = 50
    storage.mangaImageBytes.value = 5 * 1024 * 1024
    storage.coreAssetBytes.value = 1024 * 1024
    storage.usage.value = 6 * 1024 * 1024

    const originalCaches = globalThis.caches
    const originalSwDescriptor = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')
    const originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage')
    let estimateCalled = false

    try {
      Object.defineProperty(globalThis, 'caches', {
        value: {
          keys: () => Promise.reject(new Error('CacheStorage blocked')),
        },
        configurable: true,
      })
      Object.defineProperty(navigator, 'serviceWorker', {
        value: {
          getRegistrations: () => Promise.reject(new Error('SW denied')),
        },
        configurable: true,
      })
      Object.defineProperty(navigator, 'storage', {
        value: {
          estimate: () => {
            estimateCalled = true
            return Promise.resolve({ usage: 0, quota: 1000 })
          },
        },
        configurable: true,
      })

      const prev = await storage.resetAllStorage()
      expect(prev).toBe(6 * 1024 * 1024)
      expect(storage.mangaCoverCount.value).toBe(0)
      expect(storage.mangaImageBytes.value).toBe(0)
      expect(storage.coreAssetBytes.value).toBe(0)
      expect(storage.usage.value).toBe(0)
      expect(estimateCalled).toBe(true)
    } finally {
      if (originalCaches !== undefined) {
        Object.defineProperty(globalThis, 'caches', {
          value: originalCaches,
          configurable: true,
        })
      } else {
        delete (globalThis as { caches?: unknown }).caches
      }
      if (originalSwDescriptor) {
        Object.defineProperty(navigator, 'serviceWorker', originalSwDescriptor)
      } else {
        delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker
      }
      if (originalStorageDescriptor) {
        Object.defineProperty(navigator, 'storage', originalStorageDescriptor)
      }
    }
  })

  it('excludes comic-shelf:sr-models:* buckets from mangaImageBytes estimate', async () => {
    const storage = useOfflineStorage()
    const MB = 1024 * 1024

    const mockPrecache = {
      keys: async () => [new Request('http://localhost/assets/app.js')],
      match: async () => ({
        headers: new Headers({ 'content-length': String(1 * MB) }),
      }),
    }
    const mockSrModels = {
      keys: async () => [
        new Request('http://localhost/assets/2x_model.onnx'),
        new Request('http://localhost/assets/ort-wasm.wasm'),
      ],
      match: async (req: Request) => ({
        headers: new Headers({
          'content-length': String(req.url.endsWith('.wasm') ? 28 * MB : 2 * MB),
        }),
      }),
    }
    const mockCovers = {
      keys: async () =>
        Array.from({ length: 100 }, (_, i) => new Request(`http://localhost/api/covers/${i}`)),
      match: async () => null,
    }

    const originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage')
    const originalCaches = globalThis.caches

    try {
      Object.defineProperty(navigator, 'storage', {
        value: {
          estimate: () =>
            Promise.resolve({
              quota: 10 * 1024 * MB,
              usage: 41 * MB,
              usageDetails: {
                caches: 41 * MB, // 1 MB precache + 30 MB sr-models + 10 MB covers
              },
            }),
        },
        configurable: true,
      })

      const cachesMap = new Map<string, unknown>([
        ['workbox-precache-v2-http://localhost/', mockPrecache],
        ['comic-shelf:sr-models:v2', mockSrModels],
        ['manga-images-covers-cache', mockCovers],
      ])
      Object.defineProperty(globalThis, 'caches', {
        value: {
          keys: () => Promise.resolve(Array.from(cachesMap.keys())),
          open: (name: string) => Promise.resolve(cachesMap.get(name)),
          delete: (name: string) => Promise.resolve(cachesMap.delete(name)),
        },
        configurable: true,
      })

      await storage.refreshEstimate()

      expect(storage.coreAssetBytes.value).toBe(1 * MB)
      expect(storage.mangaCoverCount.value).toBe(100)
      expect(storage.mangaImageBytes.value).toBe(10 * MB)
    } finally {
      if (originalStorageDescriptor) {
        Object.defineProperty(navigator, 'storage', originalStorageDescriptor)
      }
      if (originalCaches !== undefined) {
        Object.defineProperty(globalThis, 'caches', {
          value: originalCaches,
          configurable: true,
        })
      } else {
        delete (globalThis as { caches?: unknown }).caches
      }
    }
  })

  it('uses cloned blob().size instead of arrayBuffer() when content-length header is absent', async () => {
    const storage = useOfflineStorage()
    const MB = 1024 * 1024
    const blobSpy = vi.fn<() => Promise<{ size: number }>>(async () => ({ size: 28 * MB }))
    const arrayBufferSpy = vi.fn<() => Promise<ArrayBuffer>>(async () => new ArrayBuffer(0))

    const mockSrModels = {
      keys: async () => [new Request('http://localhost/assets/ort-wasm.wasm')],
      match: async () => ({
        headers: new Headers(),
        clone: () => ({
          blob: blobSpy,
          arrayBuffer: arrayBufferSpy,
        }),
      }),
    }
    const mockPrecache = {
      keys: async () => [new Request('http://localhost/assets/app.js')],
      match: async () => ({
        headers: new Headers({ 'content-length': String(1 * MB) }),
      }),
    }
    const mockCovers = {
      keys: async () =>
        Array.from({ length: 50 }, (_, i) => new Request(`http://localhost/api/covers/${i}`)),
      match: async () => null,
    }

    const originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage')
    const originalCaches = globalThis.caches

    try {
      Object.defineProperty(navigator, 'storage', {
        value: {
          estimate: () =>
            Promise.resolve({
              quota: 10 * 1024 * MB,
              usage: 35 * MB,
              usageDetails: { caches: 35 * MB },
            }),
        },
        configurable: true,
      })

      const cachesMap = new Map<string, unknown>([
        ['workbox-precache-v2-http://localhost/', mockPrecache],
        ['comic-shelf:sr-models:v2', mockSrModels],
        ['manga-images-covers-cache', mockCovers],
      ])
      Object.defineProperty(globalThis, 'caches', {
        value: {
          keys: () => Promise.resolve(Array.from(cachesMap.keys())),
          open: (name: string) => Promise.resolve(cachesMap.get(name)),
          delete: (name: string) => Promise.resolve(cachesMap.delete(name)),
        },
        configurable: true,
      })

      await storage.refreshEstimate()

      expect(blobSpy).toHaveBeenCalledTimes(1)
      expect(arrayBufferSpy).not.toHaveBeenCalled()
      expect(storage.coreAssetBytes.value).toBe(1 * MB)
      expect(storage.mangaImageBytes.value).toBe(6 * MB)
    } finally {
      if (originalStorageDescriptor) {
        Object.defineProperty(navigator, 'storage', originalStorageDescriptor)
      }
      if (originalCaches !== undefined) {
        Object.defineProperty(globalThis, 'caches', {
          value: originalCaches,
          configurable: true,
        })
      } else {
        delete (globalThis as { caches?: unknown }).caches
      }
    }
  })

  it('measures decompressed blob().size for gzip-encoded precache entries and excludes brand-icons-cache from mangaImageBytes', async () => {
    const storage = useOfflineStorage()
    const KB = 1024
    const blobSpy = vi.fn<() => Promise<{ size: number }>>(async () => ({ size: 960 * KB }))

    // Single-chunk GZip SPA response keeps compressed wire Content-Length (340 KB) + Content-Encoding: gzip,
    // while CacheStorage stores the decompressed 960 KB body on disk
    const mockGzippedPrecache = {
      keys: async () => [new Request('http://localhost/assets/vue-core.js')],
      match: async () => ({
        headers: new Headers({
          'content-encoding': 'gzip',
          'content-length': String(340 * KB),
        }),
        clone: () => ({
          blob: blobSpy,
        }),
      }),
    }
    const mockBrandIcons = {
      keys: async () => [new Request('http://localhost/brand-icons/icon-1.webp')],
      match: async () => ({
        headers: new Headers({ 'content-length': String(12 * KB) }),
      }),
    }
    const mockCovers = {
      keys: async () => [
        new Request('http://localhost/api/library/jm/1/covers/0'),
        new Request('http://localhost/api/library/jm/2/covers/0'),
      ],
      match: async () => null,
    }

    const originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage')
    const originalCaches = globalThis.caches

    try {
      Object.defineProperty(navigator, 'storage', {
        value: {
          estimate: () =>
            Promise.resolve({
              quota: 1024 * 1024 * KB,
              usage: (960 + 12 + 90) * KB,
              usageDetails: { caches: (960 + 12 + 90) * KB },
            }),
        },
        configurable: true,
      })

      const cachesMap = new Map<string, unknown>([
        ['workbox-precache-v2-http://localhost/', mockGzippedPrecache],
        ['brand-icons-cache', mockBrandIcons],
        ['manga-images-covers-cache', mockCovers],
      ])
      Object.defineProperty(globalThis, 'caches', {
        value: {
          keys: () => Promise.resolve(Array.from(cachesMap.keys())),
          open: (name: string) => Promise.resolve(cachesMap.get(name)),
          delete: (name: string) => Promise.resolve(cachesMap.delete(name)),
        },
        configurable: true,
      })

      await storage.refreshEstimate()

      expect(blobSpy).toHaveBeenCalledTimes(1)
      expect(storage.coreAssetBytes.value).toBe(960 * KB)
      expect(storage.mangaCoverCount.value).toBe(2)
      expect(storage.mangaImageBytes.value).toBe(90 * KB)
    } finally {
      if (originalStorageDescriptor) {
        Object.defineProperty(navigator, 'storage', originalStorageDescriptor)
      }
      if (originalCaches !== undefined) {
        Object.defineProperty(globalThis, 'caches', {
          value: originalCaches,
          configurable: true,
        })
      } else {
        delete (globalThis as { caches?: unknown }).caches
      }
    }
  })

  it('normalizes empty cover cache sum from native Math.sumPrecise([]) (-0) to +0', async () => {
    const storage = useOfflineStorage()
    const originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage')
    const originalCaches = globalThis.caches

    // 模拟 Chrome 147+ / Safari 26.2+ 原生 Math.sumPrecise([]) 返回 IEEE 754 -0
    vi.stubGlobal(
      'Math',
      Object.create(Math, {
        sumPrecise: {
          value: (it: Iterable<number>) => {
            const arr = Array.from(it)
            return arr.length === 0 ? -0 : arr.reduce((a, b) => a + b, 0)
          },
        },
      }),
    )

    try {
      Object.defineProperty(navigator, 'storage', {
        value: {
          estimate: () => Promise.resolve({ quota: 1024 * 1024, usage: 0 }),
        },
        configurable: true,
      })
      Object.defineProperty(globalThis, 'caches', {
        value: {
          keys: () => Promise.resolve([]),
          open: () => Promise.resolve(undefined),
          delete: () => Promise.resolve(false),
        },
        configurable: true,
      })

      await storage.refreshEstimate()

      expect(Object.is(storage.mangaCoverCount.value, 0)).toBe(true)
      expect(storage.mangaCoverCount.value.toLocaleString()).toBe('0')
      expect(Object.is(storage.coreAssetBytes.value, 0)).toBe(true)
      expect(Object.is(storage.mangaImageBytes.value, 0)).toBe(true)
    } finally {
      vi.unstubAllGlobals()
      if (originalStorageDescriptor) {
        Object.defineProperty(navigator, 'storage', originalStorageDescriptor)
      }
      if (originalCaches !== undefined) {
        Object.defineProperty(globalThis, 'caches', {
          value: originalCaches,
          configurable: true,
        })
      } else {
        delete (globalThis as { caches?: unknown }).caches
      }
    }
  })

  it('closes a late IndexedDB handle that resolves after clearIndexedDbRecords times out', async () => {
    vi.useFakeTimers()
    const storage = useOfflineStorage()
    const closeSpy = vi.fn<() => void>()
    const originalCaches = globalThis.caches
    const originalIndexedDB = globalThis.indexedDB

    let lateOpenReq: {
      result?: { close: () => void; objectStoreNames: string[] }
      onsuccess: (() => void) | null
      onerror: (() => void) | null
      onblocked: (() => void) | null
    } | null = null

    try {
      Object.defineProperty(globalThis, 'caches', {
        value: {
          keys: () => Promise.resolve([]),
          delete: () => Promise.resolve(true),
        },
        configurable: true,
      })
      Object.defineProperty(globalThis, 'indexedDB', {
        value: {
          databases: async () => [{ name: 'workbox-expiration' }],
          open: () => {
            lateOpenReq = { onsuccess: null, onerror: null, onblocked: null }
            return lateOpenReq
          },
          deleteDatabase: () => undefined,
        },
        configurable: true,
      })

      const clearTask = storage.clearImageCache()
      await vi.advanceTimersByTimeAsync(1600)
      await clearTask

      // Simulate openReq.onsuccess firing AFTER the 1.5s timeout already settled
      expect(lateOpenReq).not.toBeNull()
      lateOpenReq!.result = { close: closeSpy, objectStoreNames: [] }
      lateOpenReq!.onsuccess?.()
      expect(closeSpy).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      if (originalCaches !== undefined) {
        Object.defineProperty(globalThis, 'caches', {
          value: originalCaches,
          configurable: true,
        })
      } else {
        delete (globalThis as { caches?: unknown }).caches
      }
      if (originalIndexedDB !== undefined) {
        Object.defineProperty(globalThis, 'indexedDB', {
          value: originalIndexedDB,
          configurable: true,
        })
      } else {
        delete (globalThis as { indexedDB?: unknown }).indexedDB
      }
    }
  })

  it('discards stale in-flight refreshEstimate results when clearImageCache runs concurrently', async () => {
    const storage = useOfflineStorage()
    const KB = 1024
    const blobGate = Promise.withResolvers<Blob>()
    let coversDeleted = false

    const originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage')
    const originalCaches = globalThis.caches
    const originalIndexedDB = globalThis.indexedDB

    try {
      Object.defineProperty(navigator, 'storage', {
        value: {
          estimate: () =>
            Promise.resolve({
              quota: 1000 * KB,
              usage: coversDeleted ? 100 * KB : 300 * KB,
              usageDetails: { caches: coversDeleted ? 100 * KB : 300 * KB },
            }),
        },
        configurable: true,
      })
      Object.defineProperty(globalThis, 'caches', {
        value: {
          keys: async () =>
            coversDeleted
              ? ['workbox-precache-v2']
              : ['workbox-precache-v2', 'manga-images-covers-cache'],
          delete: async (name: string) => {
            if (name === 'manga-images-covers-cache') coversDeleted = true
            return true
          },
          open: async (name: string) => {
            if (name === 'workbox-precache-v2') {
              return {
                keys: async () => [new Request('http://localhost/assets/app.js')],
                match: async () => ({
                  headers: new Headers({
                    'content-encoding': 'gzip',
                    'content-length': String(30 * KB),
                  }),
                  clone: () => ({
                    blob: () =>
                      coversDeleted
                        ? Promise.resolve(new Blob([new Uint8Array(100 * KB)]))
                        : blobGate.promise,
                  }),
                }),
              }
            }
            return {
              keys: async () =>
                coversDeleted
                  ? []
                  : Array.from({ length: 4 }, (_, i) => new Request(`http://localhost/c/${i}`)),
              match: async () => null,
            }
          },
        },
        configurable: true,
      })
      Object.defineProperty(globalThis, 'indexedDB', {
        value: { databases: async () => [] },
        configurable: true,
      })

      // 1. Start slow refreshEstimate (simulating StoragePopover onOpen reading gzipped blobs)
      const staleRefresh = storage.refreshEstimate()
      await Promise.resolve()

      // 2. User immediately clicks clearImageCache before staleRefresh's blob() resolves
      await storage.clearImageCache()
      expect(storage.mangaCoverCount.value).toBe(0)
      expect(storage.mangaImageBytes.value).toBe(0)

      // 3. Stale refresh finishes late; must NOT overwrite cleared 0 values
      blobGate.resolve(new Blob([new Uint8Array(100 * KB)]))
      await staleRefresh

      expect(storage.mangaCoverCount.value).toBe(0)
      expect(storage.mangaImageBytes.value).toBe(0)
      expect(storage.usage.value).toBe(100 * KB)
    } finally {
      if (originalStorageDescriptor) {
        Object.defineProperty(navigator, 'storage', originalStorageDescriptor)
      }
      if (originalCaches !== undefined) {
        Object.defineProperty(globalThis, 'caches', {
          value: originalCaches,
          configurable: true,
        })
      } else {
        delete (globalThis as { caches?: unknown }).caches
      }
      if (originalIndexedDB !== undefined) {
        Object.defineProperty(globalThis, 'indexedDB', {
          value: originalIndexedDB,
          configurable: true,
        })
      } else {
        delete (globalThis as { indexedDB?: unknown }).indexedDB
      }
    }
  })
})
