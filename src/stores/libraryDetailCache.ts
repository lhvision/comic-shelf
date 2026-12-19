import { shallowRef } from 'vue'
import {
  getComicDetail as getOfflineComicDetail,
  saveComicDetail as saveOfflineComicDetail,
} from '@/utils/offlineDb'
import type { ComicDetail } from '@/types'

/** 详情内存 LRU 缓存容量上限 */
export const MAX_DETAIL_CACHE = 20

/** `createLibraryDetailCache` 所需的外部依赖 */
export interface LibraryDetailCacheOptions {
  /** 读取当前会话用户 ID（用于离线详情读写） */
  getUserId: () => string
  /** 读取当前会话代际，用于丢弃会话重置后迟到的 IndexedDB 结果 */
  getSessionEpoch: () => number
  /** 详情写入内存后同步书架条目中的缓存页数 */
  onDetailCachedPages: (source: string, sourceId: string, cachedPages: number) => void
}

/** 书架详情内存 LRU 缓存及离线兜底读写接口 */
export interface LibraryDetailCache {
  /** 读取内存缓存并刷新 LRU 访问顺序 */
  getDetail: (source: string, sourceId: string) => ComicDetail | undefined
  /** 优先读内存，未命中时回落端侧 IndexedDB 离线详情 */
  getOrFetchOfflineDetail: (
    source: string,
    sourceId: string,
    targetUserId?: string,
  ) => Promise<ComicDetail | null>
  /** 写入详情内存缓存，超限时淘汰最久未访问项，并按需持久化到 IndexedDB */
  setDetail: (detail: ComicDetail, targetUserId?: string, persist?: boolean) => void
  /** 从内存缓存移除指定作品详情 */
  removeDetail: (source: string, sourceId: string) => void
  /** 清空详情缓存与 LRU 访问顺序 */
  clearDetailCache: () => void
}

/**
 * 创建书架详情内存缓存（LRU 上限 20）与端侧 IndexedDB 离线兜底读写器。
 */
export function createLibraryDetailCache(options: LibraryDetailCacheOptions): LibraryDetailCache {
  const { getUserId, getSessionEpoch, onDetailCachedPages } = options
  const detailCache = shallowRef<Record<string, ComicDetail>>({})
  const detailCacheAccessOrder = new Map<string, true>()

  function touchDetailCacheKey(key: string): void {
    detailCacheAccessOrder.delete(key)
    detailCacheAccessOrder.set(key, true)
  }

  function getDetail(source: string, sourceId: string): ComicDetail | undefined {
    const key = `${source}/${sourceId}`
    const detail = detailCache.value[key]
    if (detail) touchDetailCacheKey(key)
    return detail
  }

  async function getOrFetchOfflineDetail(
    source: string,
    sourceId: string,
    targetUserId?: string,
  ): Promise<ComicDetail | null> {
    const memory = getDetail(source, sourceId)
    if (memory) return memory

    const epoch = getSessionEpoch()
    const uid = targetUserId ?? getUserId()
    const offlineRecord = await getOfflineComicDetail(uid, source, sourceId)
    if (epoch !== getSessionEpoch()) return null
    if (offlineRecord) {
      // 刚从 IndexedDB 读出的离线记录无需回写同一份 Blob
      setDetail(offlineRecord, uid, false)
      return offlineRecord
    }
    return null
  }

  function setDetail(detail: ComicDetail, targetUserId?: string, persist = true): void {
    const key = `${detail.meta.source}/${detail.meta.source_id}`
    const prev = detailCache.value[key]
    touchDetailCacheKey(key)
    if (prev !== detail) {
      const next = { ...detailCache.value, [key]: detail }
      if (Object.keys(next).length > MAX_DETAIL_CACHE) {
        const oldest = detailCacheAccessOrder.keys().next().value
        if (oldest && oldest !== key) {
          delete next[oldest]
          detailCacheAccessOrder.delete(oldest)
        }
      }
      detailCache.value = next

      // 异步同步到端侧 IndexedDB 镜像
      if (persist) {
        const uid = targetUserId ?? getUserId()
        void saveOfflineComicDetail(uid, detail)
      }
    }

    // 若当前书架条目中已存在该漫画，不可变同步其缓存进度
    onDetailCachedPages(detail.meta.source, detail.meta.source_id, detail.cached_pages)
  }

  function removeDetail(source: string, sourceId: string): void {
    const key = `${source}/${sourceId}`
    detailCacheAccessOrder.delete(key)
    if (key in detailCache.value) {
      const next = { ...detailCache.value }
      delete next[key]
      detailCache.value = next
    }
  }

  function clearDetailCache(): void {
    detailCache.value = {}
    detailCacheAccessOrder.clear()
  }

  return {
    getDetail,
    getOrFetchOfflineDetail,
    setDetail,
    removeDetail,
    clearDetailCache,
  }
}
