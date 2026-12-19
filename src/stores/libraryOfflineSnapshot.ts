import { useTimeoutFn } from '@vueuse/core'
import { getAllCachedComicDetails, getShelfSnapshot, saveShelfSnapshot } from '@/utils/offlineDb'
import { createSummaryFromDetail, isFilteredLibraryParams } from '@/utils/libraryTransforms'
import type { Ref } from 'vue'
import type { LibraryFacetsResponse, LibraryQueryParams, LibrarySummary } from '@/types'

const SHELF_SNAPSHOT_DEBOUNCE_MS = 800

/** 书架端侧快照水合与持久化所需的鉴权状态 */
export interface LibraryOfflineSnapshotAuth {
  userId: Ref<string>
  checking: Ref<boolean>
  authRequired: Ref<boolean>
  authenticated: Ref<boolean>
  isDirectPass: Ref<boolean>
  isGuest: Ref<boolean>
  canWrite: Ref<boolean>
}

/** `createLibraryOfflineSnapshot` 所需的书架响应式状态与依赖 */
export interface LibraryOfflineSnapshotOptions {
  auth: LibraryOfflineSnapshotAuth
  items: Ref<LibrarySummary[]>
  facets: Ref<LibraryFacetsResponse | null>
  total: Ref<number>
  hydratedFromOffline: Ref<boolean>
  currentParams: Ref<LibraryQueryParams>
  getSessionEpoch: () => number
}

/** 书架端侧 IndexedDB 快照水合与防抖持久化接口 */
export interface LibraryOfflineSnapshot {
  /** 判断当前会话是否允许持久化全量书架快照 */
  canPersistShelfSnapshot: (uid: string) => boolean
  /** 防抖调度全量书架快照落盘（筛选态或鉴权未就绪时跳过） */
  scheduleSnapshotSave: (uid: string) => void
  /** 从端侧 IndexedDB 离线镜像中秒级还原书架数据 */
  hydrateFromOfflineSnapshot: (
    targetUserId?: string,
    options?: { includeCachedDetails?: boolean; allowOverwriteHydrated?: boolean },
  ) => Promise<boolean>
  /** 取消防抖中的快照落盘定时器 */
  stopSnapshotPersist: () => void
}

/**
 * 创建书架端侧快照持久化与离线水合控制器。
 */
export function createLibraryOfflineSnapshot(
  deps: LibraryOfflineSnapshotOptions,
): LibraryOfflineSnapshot {
  const { auth, items, facets, total, hydratedFromOffline, currentParams, getSessionEpoch } = deps
  const { userId, checking, authRequired, authenticated, isDirectPass, isGuest, canWrite } = auth

  function canPersistShelfSnapshot(uid: string): boolean {
    if (checking.value) return false
    if (authRequired.value && !authenticated.value) return false
    if (isDirectPass.value || uid.trim().startsWith('direct:')) return false
    return true
  }

  const { start: startSnapshotPersist, stop: stopSnapshotPersist } = useTimeoutFn(
    (uid: string) => {
      if (
        items.value.length > 0 &&
        canPersistShelfSnapshot(uid) &&
        !isFilteredLibraryParams(currentParams.value)
      ) {
        void saveShelfSnapshot(uid, { items: items.value, facets: facets.value })
      }
    },
    SHELF_SNAPSHOT_DEBOUNCE_MS,
    { immediate: false },
  )

  function scheduleSnapshotSave(uid: string): void {
    if (!canPersistShelfSnapshot(uid) || isFilteredLibraryParams(currentParams.value)) return
    startSnapshotPersist(uid)
  }

  /**
   * 从端侧 IndexedDB 离线镜像中秒级还原书架数据。
   * - 在线冷启动预热（`includeCachedDetails: false`）：仅读取轻量书架快照，跳过全库 `getAllCachedComicDetails` 反序列化；
   * - 离线兜底或显式调用（默认 `includeCachedDetails: true`）：同时合入单本离线缓存详情。
   */
  async function hydrateFromOfflineSnapshot(
    targetUserId?: string,
    options?: { includeCachedDetails?: boolean; allowOverwriteHydrated?: boolean },
  ): Promise<boolean> {
    const includeCachedDetails = options?.includeCachedDetails ?? true
    const allowOverwriteHydrated = options?.allowOverwriteHydrated ?? false
    const epoch = getSessionEpoch()
    try {
      const uid = (targetUserId ?? userId.value ?? '').trim()
      if (isDirectPass.value || uid.startsWith('direct:')) {
        return false
      }
      const allowCuratorAccess = uid === 'curator' && !isGuest.value && canWrite.value
      const snapshot = await getShelfSnapshot(uid)
      if (epoch !== getSessionEpoch()) return false
      let candidateItems: LibrarySummary[] = []
      let snapshotFacets: LibraryFacetsResponse | null = null

      if (snapshot && Array.isArray(snapshot.items) && snapshot.items.length > 0) {
        candidateItems = allowCuratorAccess
          ? [...snapshot.items]
          : snapshot.items.filter((i) => !i.hidden_from_guest)
        snapshotFacets = snapshot.facets ?? null
      }

      // 离线兜底时合并 comic_details 中缓存但快照中遗漏的离线阅读漫画
      if (includeCachedDetails) {
        try {
          const cachedDetails = await getAllCachedComicDetails(uid)
          if (epoch !== getSessionEpoch()) return false
          if (cachedDetails.length > 0) {
            const existingKeys = new Set(candidateItems.map((i) => `${i.source}:${i.source_id}`))
            for (const detail of cachedDetails) {
              if (!allowCuratorAccess && detail.meta?.hidden_from_guest) {
                continue
              }
              const key = `${detail.meta.source}:${detail.meta.source_id}`
              if (!existingKeys.has(key)) {
                candidateItems.push(createSummaryFromDetail(detail))
                existingKeys.add(key)
              }
            }
          }
        } catch {
          // 忽略单本详情读取异常
        }
      }

      if (!allowCuratorAccess) {
        candidateItems = candidateItems.filter((i) => !i.hidden_from_guest)
      }

      if (candidateItems.length > 0) {
        if (items.value.length === 0 || (allowOverwriteHydrated && hydratedFromOffline.value)) {
          items.value = candidateItems
          facets.value = snapshotFacets
          total.value = candidateItems.length
        }
        hydratedFromOffline.value = true
        return true
      }
    } catch {
      // ignore IndexedDB error
    }
    return false
  }

  return {
    canPersistShelfSnapshot,
    scheduleSnapshotSave,
    hydrateFromOfflineSnapshot,
    stopSnapshotPersist,
  }
}
