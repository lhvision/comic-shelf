import { computed, ref } from 'vue'
import { createGlobalState } from '@vueuse/core'
import { clearAllMetadataDb } from '@/utils/offlineDb'
import { formatBytes } from '@/utils/format'
import { clamp, sumPrecise } from '@/utils/math'

export const MANGA_COVER_MAX_BUDGET = 1000
const FALLBACK_COVER_SIZE_BYTES = 45 * 1024
const MIN_ESTIMATED_COVER_SIZE_BYTES = 30 * 1024
const FALLBACK_PRECACHE_SIZE_BYTES = 950 * 1024
const INDEXED_DB_CLEAR_TIMEOUT_MS = 1500

export const useOfflineStorage = createGlobalState(() => {
  const usage = ref(0)
  const quota = ref(0)
  const mangaCoverCount = ref(0)
  const mangaImageBytes = ref(0)
  const clearing = ref(false)
  let estimating = false

  const isSupported = computed(() => {
    return (
      typeof navigator !== 'undefined' &&
      'storage' in navigator &&
      typeof navigator.storage?.estimate === 'function'
    )
  })

  // 物理磁盘配额百分比
  const percentage = computed(() => {
    if (!quota.value || quota.value <= 0) return 0
    return clamp((usage.value / quota.value) * 100, 0, 100)
  })

  // 书库封面离线预算百分比（相对于 1,000 张上限）
  const budgetPercentage = computed(() => {
    if (mangaCoverCount.value <= 0) return 0
    return clamp((mangaCoverCount.value / MANGA_COVER_MAX_BUDGET) * 100, 0, 100)
  })

  const usageFormatted = computed(() => formatBytes(usage.value))
  const quotaFormatted = computed(() => formatBytes(quota.value))

  const coreAssetBytes = ref(0)
  const coreAssetBytesFormatted = computed(() => formatBytes(coreAssetBytes.value))
  const mangaImageBytesFormatted = computed(() => formatBytes(mangaImageBytes.value))

  const environmentStatus = computed<'ready' | 'insecure_http' | 'unsupported'>(() => {
    if (typeof window === 'undefined') return 'ready'
    if (window.isSecureContext === false) return 'insecure_http'
    if (!('serviceWorker' in navigator) || typeof caches === 'undefined') return 'unsupported'
    return 'ready'
  })

  const badgeText = computed(() => {
    return '离线存储'
  })

  async function refreshEstimate(): Promise<void> {
    if (typeof window === 'undefined') return
    if (estimating) return
    estimating = true
    try {
      if (!isSupported.value) return
      const estimate = await navigator.storage.estimate()
      usage.value = estimate.usage ?? 0
      quota.value = estimate.quota ?? 0

      // 细分探测 CacheStorage 中的核心资产预缓存与书库封面缓存
      if (typeof caches === 'undefined') return
      const cacheKeys = await caches.keys()

      // 并行度量预缓存体积、自愈清理旧正文画页缓存并统计封面缓存数量
      const precacheKeys = cacheKeys.filter((k) => k.includes('precache'))
      const coverCacheNames = cacheKeys.filter(
        (k) => k.includes('cover') && !k.includes('precache'),
      )

      const precacheTask = Promise.all(
        precacheKeys.map(async (name) => {
          try {
            const cache = await caches.open(name)
            const requests = await cache.keys()
            const sizes = await Promise.all(
              requests.map((req) =>
                cache
                  .match(req)
                  .then((res) => {
                    if (!res) return 0
                    const len = res.headers.get('content-length')
                    return len ? parseInt(len, 10) || 0 : 0
                  })
                  .catch(() => 0),
              ),
            )
            return sumPrecise(sizes)
          } catch {
            return 0
          }
        }),
      )

      const legacyCleanupTask = cacheKeys.includes('manga-images-cache')
        ? caches.delete('manga-images-cache').catch(() => false)
        : Promise.resolve(false)

      const coverCountTask = Promise.all(
        coverCacheNames.map(async (name) => {
          try {
            const cache = await caches.open(name)
            const requests = await cache.keys()
            return requests.length
          } catch {
            return 0
          }
        }),
      )

      const [precacheBuckets, , coverCounts] = await Promise.all([
        precacheTask,
        legacyCleanupTask,
        coverCountTask,
      ])

      let precacheBytes = sumPrecise(precacheBuckets)
      // 兜底：若存在 Precache 桶但 headers 无 content-length（如 chunked/开发代理），使用构建期典型基线 ~950 KiB
      if (precacheKeys.length > 0 && precacheBytes === 0) {
        precacheBytes = FALLBACK_PRECACHE_SIZE_BYTES
      }
      coreAssetBytes.value = precacheBytes

      const coverCount = sumPrecise(coverCounts)
      mangaCoverCount.value = coverCount

      // 4. 计算封面物理真实占用
      if (coverCount === 0) {
        mangaImageBytes.value = 0
        return
      }

      const usageDetails = (estimate as unknown as { usageDetails?: { caches?: number } })
        ?.usageDetails
      const cachesTotal = usageDetails?.caches

      if (typeof cachesTotal === 'number' && cachesTotal > 0) {
        mangaImageBytes.value = Math.max(
          coverCount * MIN_ESTIMATED_COVER_SIZE_BYTES,
          cachesTotal - coreAssetBytes.value,
        )
      } else if (usage.value > coreAssetBytes.value) {
        mangaImageBytes.value = Math.max(
          coverCount * MIN_ESTIMATED_COVER_SIZE_BYTES,
          usage.value - coreAssetBytes.value,
        )
      } else {
        mangaImageBytes.value = coverCount * FALLBACK_COVER_SIZE_BYTES
      }
    } catch {
      // 降级守卫
    } finally {
      estimating = false
    }
  }

  /**
   * 深度清空指定 IndexedDB 内部的数据表记录并尝试删除数据库，
   * 避免因 Service Worker 长连接未释放导致 deleteDatabase 触发 blocked 挂起。
   * 增加 1.5s 兜底超时与 onabort 容错，防止 IDB 事务异常挂死。
   */
  async function clearIndexedDbRecords(dbName: string): Promise<void> {
    if (typeof indexedDB === 'undefined') return
    const { promise, resolve } = Promise.withResolvers<void>()

    // 1.5s 兜底定时器，防止 IDB 锁死阻塞整个重置流程
    const timer = setTimeout(resolve, INDEXED_DB_CLEAR_TIMEOUT_MS)

    try {
      const openReq = indexedDB.open(dbName)
      openReq.onsuccess = () => {
        const db = openReq.result
        const storesToClear = Array.from(db.objectStoreNames)

        if (storesToClear.length > 0) {
          try {
            const tx = db.transaction(storesToClear, 'readwrite')
            for (const name of storesToClear) {
              tx.objectStore(name).clear()
            }
            const done = () => {
              clearTimeout(timer)
              db.close()
              resolve()
            }
            tx.oncomplete = done
            tx.onerror = done
            tx.onabort = done
          } catch {
            clearTimeout(timer)
            db.close()
            resolve()
          }
        } else {
          clearTimeout(timer)
          db.close()
          resolve()
        }
      }
      openReq.onerror = () => {
        clearTimeout(timer)
        resolve()
      }
      openReq.onblocked = () => {
        clearTimeout(timer)
        resolve()
      }
    } catch {
      clearTimeout(timer)
      resolve()
    }

    await promise

    try {
      indexedDB.deleteDatabase(dbName)
    } catch {
      // 降级容错
    }
  }

  async function clearImageCache(): Promise<{ freedBytes: number; freedCount: number }> {
    if (typeof caches === 'undefined' || clearing.value) return { freedBytes: 0, freedCount: 0 }
    clearing.value = true
    const prevBytes = mangaImageBytes.value
    const prevCount = mangaCoverCount.value

    try {
      const keys = await caches.keys()
      const imageCaches = keys.filter(
        (k) =>
          k.includes('manga-images') ||
          k.includes('images') ||
          k.includes('illustration') ||
          k.includes('illustrations'),
      )

      await Promise.all(imageCaches.map((name) => caches.delete(name)))

      // 立即重置前端内存状态，防止异步延迟出现视觉残留
      mangaCoverCount.value = 0
      mangaImageBytes.value = 0

      // 清理与漫画画页及 Workbox 过期索引相关的 IndexedDB 记录，保护用户书架元数据
      if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
        try {
          const dbs = await indexedDB.databases()
          const targetNames = dbs
            .map((db) => db.name)
            .filter(
              (name): name is string =>
                Boolean(name) &&
                (name!.includes('manga') ||
                  name!.includes('illustration') ||
                  name!.includes('workbox')),
            )
          await Promise.all(targetNames.map((name) => clearIndexedDbRecords(name)))
        } catch {
          // ignore
        }
      } else {
        await clearIndexedDbRecords('workbox-expiration')
      }

      await refreshEstimate()

      const freedBytes = prevBytes || prevCount * FALLBACK_COVER_SIZE_BYTES
      return { freedBytes, freedCount: prevCount }
    } finally {
      clearing.value = false
    }
  }

  async function resetAllStorage(): Promise<number> {
    if (typeof window === 'undefined' || clearing.value) return 0
    clearing.value = true
    const prevUsage = usage.value

    try {
      const tasks: Promise<unknown>[] = []

      if (typeof caches !== 'undefined') {
        tasks.push(
          caches.keys().then((keys) => Promise.all(keys.map((name) => caches.delete(name)))),
        )
      }

      if ('serviceWorker' in navigator) {
        tasks.push(
          navigator.serviceWorker
            .getRegistrations()
            .then((regs) => Promise.all(regs.map((reg) => reg.unregister()))),
        )
      }

      // 清理全部 IndexedDB 缓存元数据
      if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
        tasks.push(
          indexedDB
            .databases()
            .then((dbs) => {
              const targetNames = dbs
                .map((db) => db.name)
                .filter(
                  (name): name is string =>
                    Boolean(name) &&
                    (name!.includes('workbox') ||
                      name!.includes('manga') ||
                      name!.includes('illustration')),
                )
              return Promise.all(targetNames.map((name) => clearIndexedDbRecords(name)))
            })
            .catch(() => undefined),
        )
      } else {
        tasks.push(clearIndexedDbRecords('workbox-expiration'))
      }

      tasks.push(clearAllMetadataDb())
      await Promise.all(tasks)

      mangaCoverCount.value = 0
      mangaImageBytes.value = 0
      coreAssetBytes.value = 0
      usage.value = 0

      await refreshEstimate()
      return prevUsage
    } finally {
      clearing.value = false
    }
  }

  return {
    usage,
    quota,
    percentage,
    budgetPercentage,
    mangaCoverCount,
    mangaImageBytes,
    coreAssetBytes,
    usageFormatted,
    quotaFormatted,
    mangaImageBytesFormatted,
    coreAssetBytesFormatted,
    badgeText,
    environmentStatus,
    clearing,
    refreshEstimate,
    clearImageCache,
    resetAllStorage,
  }
})
