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
  let activeEstimate: Promise<void> | null = null
  let estimateEpoch = 0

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

  async function measureCacheBucketsBytes(names: string[]): Promise<number> {
    if (names.length === 0) return 0
    const bucketSizes = await Promise.all(
      names.map(async (name) => {
        try {
          const cache = await caches.open(name)
          const requests = await cache.keys()
          const sizes = await Promise.all(
            requests.map((req) =>
              cache
                .match(req)
                .then(async (res) => {
                  if (!res) return 0
                  const encoding = res.headers.get('content-encoding')?.trim().toLowerCase()
                  const isEncoded = Boolean(encoding && encoding !== 'identity')
                  const len = res.headers.get('content-length')
                  const parsed = len ? parseInt(len, 10) : 0
                  const headerBytes = Number.isFinite(parsed) && parsed > 0 ? parsed : 0

                  // 未经传输压缩时 Content-Length 即落盘字节；带 Content-Encoding（如单块 GZip 的 JS/CSS）时
                  // Content-Length 为压缩后线长，须优先走下方 cloned.blob().size 对齐 CacheStorage 解压后磁盘占用
                  if (!isEncoded && headerBytes > 0) return headerBytes

                  if (typeof res.clone === 'function') {
                    const cloned = res.clone()
                    // 优先读取 Blob.size（由浏览器按磁盘/句柄计长），避免未带 content-length 的 28 MB .wasm 响应拷贝进 JS 堆
                    if (typeof cloned.blob === 'function') {
                      const blob = await cloned.blob()
                      return blob.size
                    }
                    if (typeof cloned.arrayBuffer === 'function') {
                      const buf = await cloned.arrayBuffer()
                      return buf.byteLength
                    }
                  }
                  return headerBytes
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
    return sumPrecise(bucketSizes)
  }

  async function refreshEstimate(): Promise<void> {
    if (typeof window === 'undefined') return
    if (activeEstimate) return activeEstimate
    const epoch = ++estimateEpoch
    const task = (async () => {
      try {
        if (!isSupported.value) return
        const estimate = await navigator.storage.estimate()
        if (epoch !== estimateEpoch) return
        usage.value = estimate.usage ?? 0
        quota.value = estimate.quota ?? 0

        // 细分探测 CacheStorage 中的核心资产预缓存、超分模型桶与书库封面缓存
        if (typeof caches === 'undefined') return
        const cacheKeys = await caches.keys()
        if (epoch !== estimateEpoch) return

        // 并行度量预缓存体积、非封面运行时桶（超分模型与看板头像）、自愈清理旧正文画页缓存并统计封面缓存数量
        const precacheKeys = cacheKeys.filter((k) => k.includes('precache'))
        const nonCoverAuxCacheNames = cacheKeys.filter(
          (k) =>
            k.startsWith('comic-shelf:sr-models:') ||
            k === 'brand-icons-cache' ||
            k.startsWith('img-auto-parallax'),
        )
        const coverCacheNames = cacheKeys.filter(
          (k) => k.includes('cover') && !k.includes('precache'),
        )

        const precacheTask = measureCacheBucketsBytes(precacheKeys)
        const nonCoverAuxTask = measureCacheBucketsBytes(nonCoverAuxCacheNames)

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

        const [measuredPrecacheBytes, nonCoverAuxBytes, , coverCounts] = await Promise.all([
          precacheTask,
          nonCoverAuxTask,
          legacyCleanupTask,
          coverCountTask,
        ])
        if (epoch !== estimateEpoch) return

        let precacheBytes = measuredPrecacheBytes
        // 兜底：若存在 Precache 桶但 headers 无 content-length（如 chunked/开发代理），使用构建期典型基线 ~950 KiB
        if (precacheKeys.length > 0 && precacheBytes === 0) {
          precacheBytes = FALLBACK_PRECACHE_SIZE_BYTES
        }
        coreAssetBytes.value = precacheBytes

        const coverCount = sumPrecise(coverCounts)
        mangaCoverCount.value = coverCount

        // 4. 计算封面物理真实占用（扣除核心预缓存与超分模型/WASM 权重桶，避免把几十 MB 模型误算成封面缓存）
        if (coverCount === 0) {
          mangaImageBytes.value = 0
          return
        }

        const usageDetails = (estimate as unknown as { usageDetails?: { caches?: number } })
          ?.usageDetails
        const cachesTotal = usageDetails?.caches
        const nonCoverBytes = coreAssetBytes.value + nonCoverAuxBytes

        if (typeof cachesTotal === 'number' && cachesTotal > 0) {
          mangaImageBytes.value = Math.max(
            coverCount * MIN_ESTIMATED_COVER_SIZE_BYTES,
            cachesTotal - nonCoverBytes,
          )
        } else if (usage.value > nonCoverBytes) {
          mangaImageBytes.value = Math.max(
            coverCount * MIN_ESTIMATED_COVER_SIZE_BYTES,
            usage.value - nonCoverBytes,
          )
        } else {
          mangaImageBytes.value = coverCount * FALLBACK_COVER_SIZE_BYTES
        }
      } catch {
        // 降级守卫
      } finally {
        if (epoch === estimateEpoch) {
          activeEstimate = null
        }
      }
    })()
    activeEstimate = task
    return task
  }

  /**
   * 深度清空指定 IndexedDB 内部的数据表记录并尝试删除数据库，
   * 避免因 Service Worker 长连接未释放导致 deleteDatabase 触发 blocked 挂起。
   * 增加 1.5s 兜底超时与 onabort 容错，防止 IDB 事务异常挂死。
   */
  async function clearIndexedDbRecords(dbName: string): Promise<void> {
    if (typeof indexedDB === 'undefined') return
    const { promise, resolve } = Promise.withResolvers<void>()
    let settled = false

    const finishOpen = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }

    // 1.5s 兜底定时器，防止 IDB 锁死阻塞整个重置流程；超时后到达的晚熟句柄立即 close 防阻塞删库
    const timer = setTimeout(finishOpen, INDEXED_DB_CLEAR_TIMEOUT_MS)

    try {
      const openReq = indexedDB.open(dbName)
      openReq.onsuccess = () => {
        const db = openReq.result
        if (settled) {
          db.close()
          return
        }
        const storesToClear = Array.from(db.objectStoreNames)

        if (storesToClear.length > 0) {
          try {
            const tx = db.transaction(storesToClear, 'readwrite')
            for (const name of storesToClear) {
              tx.objectStore(name).clear()
            }
            const done = () => {
              db.close()
              finishOpen()
            }
            tx.oncomplete = done
            tx.onerror = done
            tx.onabort = done
          } catch {
            db.close()
            finishOpen()
          }
        } else {
          db.close()
          finishOpen()
        }
      }
      openReq.onerror = finishOpen
      openReq.onblocked = finishOpen
    } catch {
      finishOpen()
    }

    await promise

    try {
      const delReq = indexedDB.deleteDatabase(dbName)
      if (delReq && typeof delReq === 'object') {
        const { promise: delPromise, resolve: resolveDel } = Promise.withResolvers<void>()
        const delTimer = setTimeout(resolveDel, INDEXED_DB_CLEAR_TIMEOUT_MS)
        const finishDel = () => {
          clearTimeout(delTimer)
          resolveDel()
        }
        delReq.onsuccess = finishDel
        delReq.onerror = finishDel
        delReq.onblocked = finishDel
        await delPromise
      }
    } catch {
      // 降级容错
    }
  }

  /** 清理与漫画画页及 Workbox 过期索引相关的 IndexedDB 记录，保护用户书架元数据（indexedDB.databases 为 Chrome 71+ / Safari 15.4+ Baseline） */
  async function clearCacheIndexedDbs(): Promise<void> {
    if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return
    try {
      const dbs = await indexedDB.databases()
      const targetNames = dbs
        .map((db) => db.name)
        .filter(
          (name): name is string =>
            typeof name === 'string' &&
            (name.includes('manga') || name.includes('illustration') || name.includes('workbox')),
        )
      await Promise.all(targetNames.map((name) => clearIndexedDbRecords(name)))
    } catch {
      // ignore
    }
  }

  async function clearImageCache(): Promise<{ freedBytes: number; freedCount: number }> {
    if (typeof caches === 'undefined' || clearing.value) return { freedBytes: 0, freedCount: 0 }
    clearing.value = true
    estimateEpoch++
    activeEstimate = null
    const prevBytes = mangaImageBytes.value
    const prevCount = mangaCoverCount.value

    try {
      const keys = await caches.keys()
      const imageCaches = keys.filter((k) => k.includes('images') || k.includes('illustration'))

      await Promise.all(imageCaches.map((name) => caches.delete(name)))

      // 立即重置前端内存状态，防止异步延迟出现视觉残留
      mangaCoverCount.value = 0
      mangaImageBytes.value = 0

      await clearCacheIndexedDbs()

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
    estimateEpoch++
    activeEstimate = null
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
      tasks.push(clearCacheIndexedDbs())
      tasks.push(clearAllMetadataDb())
      await Promise.allSettled(tasks)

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
