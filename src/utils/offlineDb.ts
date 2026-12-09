/**
 * @file offlineDb.ts
 * @description 客户端离线元数据 IndexedDB 持久化模块（comic-shelf-meta）。
 *
 * 核心契约：
 * 1. 0 外部依赖，原生包装 IndexedDB 事务操作，零 bundle 体积膨胀；
 * 2. 按用户身份（userId/role）隔离存储书架快照（items, facets, providers）与漫画详情（comic_details）；
 * 3. 漫画详情采用 LRU 自动淘汰（上限 200 本），防止端侧元数据无限膨胀；
 * 4. 离线记账队列（offline_actions）承载翻页进度与喜欢标记，支持网络自愈批量回写；
 * 5. 全面防御 SSR/无私有沙盒环境与事务超时异常。
 */

import { normalizeStorageUserKey } from '@/composables/useAuth'
import {
  decodeCompactDetail,
  encodeCompactDetail,
  type CompactComicDetailWire,
} from '@/utils/compactDetail'
import type { ComicDetail, LibraryFacetsResponse, LibrarySummary, ProviderInfo } from '@/types'

const DB_NAME = 'comic-shelf-meta'
const DB_VERSION = 1

const STORE_SHELF = 'shelf_snapshots'
const STORE_DETAILS = 'comic_details'
const STORE_ACTIONS = 'offline_actions'

const MAX_CACHED_DETAILS = 200
const DETAIL_LRU_TOUCH_INTERVAL_MS = 5 * 60 * 1000

export interface ShelfSnapshotData {
  key: string
  items: LibrarySummary[]
  facets: LibraryFacetsResponse | null
  providers: ProviderInfo[]
  timestamp: number
}

export interface CachedComicDetailRecord {
  key: string
  source: string
  sourceId: string
  detail: ComicDetail | CompactComicDetailWire
  timestamp: number
}

export type OfflineActionType = 'reading_progress' | 'favorite'

export interface OfflineActionRecord {
  id?: number
  userId?: string
  type: OfflineActionType
  payload: Record<string, unknown>
  timestamp: number
}

let dbInstance: IDBDatabase | null = null
let dbOpeningPromise: Promise<IDBDatabase | null> | null = null
let openEpoch = 0

function openTransaction(
  db: IDBDatabase,
  storeNames: string | string[],
  mode: IDBTransactionMode,
  relaxed = false,
): IDBTransaction {
  if (mode === 'readwrite' && relaxed) {
    return db.transaction(storeNames, mode, { durability: 'relaxed' })
  }
  return db.transaction(storeNames, mode)
}

export function isIndexedDbSupported(): boolean {
  return typeof window !== 'undefined' && typeof indexedDB !== 'undefined'
}

/**
 * 安全打开并复用 IndexedDB 数据库连接
 */
export async function openOfflineDb(): Promise<IDBDatabase | null> {
  if (!isIndexedDbSupported()) return null
  if (dbInstance) return dbInstance
  if (dbOpeningPromise) return dbOpeningPromise

  const epoch = openEpoch
  const { promise, resolve } = Promise.withResolvers<IDBDatabase | null>()
  dbOpeningPromise = promise

  try {
    const request = indexedDB.open(DB_NAME, DB_VERSION)

    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_SHELF)) {
        db.createObjectStore(STORE_SHELF, { keyPath: 'key' })
      }
      if (!db.objectStoreNames.contains(STORE_DETAILS)) {
        const detailStore = db.createObjectStore(STORE_DETAILS, { keyPath: 'key' })
        detailStore.createIndex('timestamp', 'timestamp', { unique: false })
      }
      if (!db.objectStoreNames.contains(STORE_ACTIONS)) {
        db.createObjectStore(STORE_ACTIONS, { keyPath: 'id', autoIncrement: true })
      }
    }

    let settled = false
    const settle = (db: IDBDatabase | null) => {
      if (settled) return
      settled = true
      if (dbOpeningPromise === promise) {
        dbOpeningPromise = null
      }
      resolve(db)
    }

    request.onsuccess = () => {
      const opened = request.result
      // 若此前因 onblocked / clearAllMetadataDb 已提前作废，或已有其他活跃连接，立即关闭多余句柄防止阻塞与泄漏
      if (settled || dbInstance || epoch !== openEpoch) {
        if (opened && opened !== dbInstance) {
          opened.close()
        }
        settle(null)
        return
      }
      dbInstance = opened
      dbInstance.onversionchange = () => {
        dbInstance?.close()
        dbInstance = null
      }
      dbInstance.onclose = () => {
        dbInstance = null
      }
      settle(dbInstance)
    }

    request.onerror = () => {
      settle(null)
    }

    request.onblocked = () => {
      settle(null)
    }
  } catch {
    if (dbOpeningPromise === promise) {
      dbOpeningPromise = null
    }
    resolve(null)
  }

  return promise
}

/* ---------------- 1. 书架快照管理 ---------------- */
/**
 * 仅明确标识为馆长（`curator`）时才允许跨键回退与读取 `hidden_from_guest` 作品。
 * 访客（`guest:*`）、单本直达沙箱（`direct:*`）与未认证缺省键（`default`）一律严格隔离。
 */
function isCuratorUserKey(userKey?: string): boolean {
  return userKey === 'curator'
}

function isDirectPassUserKey(userKey?: string): boolean {
  return Boolean(userKey && userKey.startsWith('direct:'))
}

/**
 * 保存书架列表、全貌统计与数据源快照至 IndexedDB
 */
export async function saveShelfSnapshot(
  userId: string,
  data: {
    items: LibrarySummary[]
    facets: LibraryFacetsResponse | null
    providers?: ProviderInfo[]
  },
): Promise<void> {
  const userKey = normalizeStorageUserKey(userId)
  // 单本直达沙箱用户禁止写入任何书架快照
  if (isDirectPassUserKey(userKey)) return

  const db = await openOfflineDb()
  if (!db) return

  const record: ShelfSnapshotData = {
    key: `shelf_${userKey}`,
    items: data.items,
    facets: data.facets,
    providers: data.providers ?? [],
    timestamp: Date.now(),
  }

  const { promise, resolve } = Promise.withResolvers<void>()
  try {
    const tx = openTransaction(db, STORE_SHELF, 'readwrite', true)
    const store = tx.objectStore(STORE_SHELF)
    store.put(record)

    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
    tx.onabort = () => resolve()
  } catch {
    resolve()
  }
  return promise
}

/**
 * 获取指定用户的书架离线快照
 */
export async function getShelfSnapshot(userId?: string): Promise<ShelfSnapshotData | null> {
  const db = await openOfflineDb()
  if (!db) return null

  const userKey = normalizeStorageUserKey(userId)
  // 单本直达沙箱用户禁止读取任何书架快照
  if (isDirectPassUserKey(userKey)) return null

  const allowCuratorAccess = isCuratorUserKey(userKey)
  const snapshotKey = `shelf_${userKey}`

  const { promise, resolve } = Promise.withResolvers<ShelfSnapshotData | null>()
  try {
    const tx = db.transaction(STORE_SHELF, 'readonly')
    const store = tx.objectStore(STORE_SHELF)
    const req = store.get(snapshotKey)

    req.onsuccess = () => {
      const res = req.result as ShelfSnapshotData | undefined
      if (res) {
        if (!allowCuratorAccess && Array.isArray(res.items)) {
          resolve({
            ...res,
            items: res.items.filter((item) => !item.hidden_from_guest),
          })
          return
        }
        resolve(res)
        return
      }

      // 严格白名单防御：仅馆长身份允许跨键回退，杜绝 guest / direct / default 越权读取馆长快照
      if (!allowCuratorAccess) {
        resolve(null)
        return
      }

      // 馆长容错托底：若尚未写入 shelf_curator，回退使用时间戳最新的有效书架快照
      const allReq = store.getAll()
      allReq.onsuccess = () => {
        const all = (allReq.result as ShelfSnapshotData[]) || []
        if (all.length > 0) {
          all.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
          resolve(all[0] || null)
        } else {
          resolve(null)
        }
      }
      allReq.onerror = () => resolve(null)
    }
    req.onerror = () => resolve(null)
    tx.onerror = () => resolve(null)
  } catch {
    resolve(null)
  }
  return promise
}

/* ---------------- 2. 漫画详情缓存（LRU 200） ---------------- */

/**
 * 保存单本漫画详情至 IndexedDB
 */
export async function saveComicDetail(userId: string, detail: ComicDetail): Promise<void> {
  const db = await openOfflineDb()
  if (!db || !detail?.meta?.source || !detail.meta.source_id) return

  const userKey = normalizeStorageUserKey(userId)
  const key = `${userKey}/${detail.meta.source}/${detail.meta.source_id}`
  const record: CachedComicDetailRecord = {
    key,
    source: detail.meta.source,
    sourceId: detail.meta.source_id,
    detail: encodeCompactDetail(detail),
    timestamp: Date.now(),
  }

  const { promise, resolve } = Promise.withResolvers<void>()
  try {
    const tx = openTransaction(db, STORE_DETAILS, 'readwrite', true)
    const store = tx.objectStore(STORE_DETAILS)
    store.put(record)

    // LRU 淘汰：若超过最大条目数，按 timestamp 升序删除最久未访问记录
    const countReq = store.count()
    countReq.onsuccess = () => {
      if (countReq.result > MAX_CACHED_DETAILS) {
        const index = store.index('timestamp')
        let toDelete = countReq.result - MAX_CACHED_DETAILS
        const cursorReq = index.openCursor()
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result
          if (cursor && toDelete > 0) {
            cursor.delete()
            toDelete--
            cursor.continue()
          }
        }
      }
    }

    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
    tx.onabort = () => resolve()
  } catch {
    resolve()
  }
  return promise
}

function safeDecodeDetail(raw: ComicDetail | CompactComicDetailWire): ComicDetail | null {
  try {
    return decodeCompactDetail(raw)
  } catch {
    return null
  }
}

function touchDetailLruInBackground(db: IDBDatabase, record: CachedComicDetailRecord): void {
  const now = Date.now()
  if (now - (record.timestamp || 0) < DETAIL_LRU_TOUCH_INTERVAL_MS) return
  try {
    const tx = openTransaction(db, STORE_DETAILS, 'readwrite', true)
    tx.objectStore(STORE_DETAILS).put({
      ...record,
      detail: encodeCompactDetail(record.detail),
      timestamp: now,
    })
  } catch {
    // 后台刷新 LRU 失败不影响读取结果
  }
}

/**
 * 从 IndexedDB 获取单本漫画详情（readonly 事务零写锁，超期后后台松弛更新 LRU）
 */
export async function getComicDetail(
  userId: string,
  source: string,
  sourceId: string,
): Promise<ComicDetail | null> {
  const db = await openOfflineDb()
  if (!db || !source || !sourceId) return null

  const userKey = normalizeStorageUserKey(userId)
  // 单本直达沙箱用户严格限定只能访问自身授权的那一本漫画
  if (isDirectPassUserKey(userKey) && userKey !== `direct:${source}:${sourceId}`) {
    return null
  }
  const allowCuratorAccess = isCuratorUserKey(userKey)
  const key = `${userKey}/${source}/${sourceId}`

  const { promise, resolve } = Promise.withResolvers<ComicDetail | null>()
  try {
    const tx = openTransaction(db, STORE_DETAILS, 'readonly')
    const store = tx.objectStore(STORE_DETAILS)
    const req = store.get(key)

    req.onsuccess = () => {
      const res = req.result as CachedComicDetailRecord | undefined
      if (res?.detail) {
        // 非馆长身份安全防御：禁止离线读取对访客隐藏的漫画
        if (!allowCuratorAccess && res.detail.meta?.hidden_from_guest) {
          resolve(null)
          return
        }
        const decoded = safeDecodeDetail(res.detail)
        resolve(decoded)
        if (decoded) touchDetailLruInBackground(db, res)
        return
      }

      // 严格白名单防御：非馆长身份未命中自有缓存时，严禁跨租户兜底
      if (!allowCuratorAccess) {
        resolve(null)
        return
      }

      // 馆长容错降级：扫描本地缓存（上限 200 条）取最新一条匹配作品
      const fallbackReq = store.getAll()
      fallbackReq.onsuccess = () => {
        const records = (fallbackReq.result as CachedComicDetailRecord[]) || []
        let match: CachedComicDetailRecord | null = null
        for (const r of records) {
          if (r.source === source && r.sourceId === sourceId && r.detail) {
            if (!match || (r.timestamp || 0) > (match.timestamp || 0)) {
              match = r
            }
          }
        }
        if (match?.detail) {
          const decoded = safeDecodeDetail(match.detail)
          resolve(decoded)
          if (decoded) touchDetailLruInBackground(db, match)
        } else {
          resolve(null)
        }
      }
      fallbackReq.onerror = () => resolve(null)
    }
    req.onerror = () => resolve(null)
    tx.onerror = () => resolve(null)
  } catch {
    resolve(null)
  }
  return promise
}

/**
 * 获取 IndexedDB 中缓存的全部漫画详情（严格按用户身份前缀隔离，仅馆长允许空前缀回退）
 */
export async function getAllCachedComicDetails(userId?: string): Promise<ComicDetail[]> {
  const db = await openOfflineDb()
  if (!db) return []

  const userKey = normalizeStorageUserKey(userId)
  if (isDirectPassUserKey(userKey)) return []
  const allowCuratorAccess = isCuratorUserKey(userKey)
  const { promise, resolve } = Promise.withResolvers<ComicDetail[]>()
  try {
    const tx = openTransaction(db, STORE_DETAILS, 'readonly')
    const store = tx.objectStore(STORE_DETAILS)
    const req = store.getAll()

    req.onsuccess = () => {
      const records = (req.result as CachedComicDetailRecord[]) || []
      const matched = records.filter((r) => r.key.startsWith(`${userKey}/`))
      const target = matched.length > 0 || !allowCuratorAccess ? matched : records
      let rawDetails = target.map((r) => r.detail).filter(Boolean)
      if (!allowCuratorAccess) {
        rawDetails = rawDetails.filter((d) => !d.meta?.hidden_from_guest)
      }
      const decoded: ComicDetail[] = []
      for (const raw of rawDetails) {
        const item = safeDecodeDetail(raw)
        if (item) decoded.push(item)
      }
      resolve(decoded)
    }
    req.onerror = () => resolve([])
    tx.onerror = () => resolve([])
  } catch {
    resolve([])
  }
  return promise
}

/**
 * 从 IndexedDB 中删除指定漫画的详情缓存。
 * - 传入 `targetUserId`（如 403/404 越权或隐藏回落）：仅精准删除该用户命名空间下的记录，严禁波及同设备其他用户的离线缓存；
 * - 省略 `targetUserId`（如作品被彻底删除）：清理全部用户维度的记录。
 */
export async function deleteCachedComicDetail(
  source: string,
  sourceId: string,
  targetUserId?: string,
): Promise<void> {
  const db = await openOfflineDb()
  if (!db || !source || !sourceId) return

  const { promise, resolve } = Promise.withResolvers<void>()
  try {
    const tx = openTransaction(db, STORE_DETAILS, 'readwrite', true)
    const store = tx.objectStore(STORE_DETAILS)
    if (targetUserId !== undefined) {
      store.delete(`${normalizeStorageUserKey(targetUserId)}/${source}/${sourceId}`)
    } else {
      const req = store.getAll()
      req.onsuccess = () => {
        const records = (req.result as CachedComicDetailRecord[]) || []
        for (const r of records) {
          if (r.source === source && r.sourceId === sourceId) {
            store.delete(r.key)
          }
        }
      }
      req.onerror = () => resolve()
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
    tx.onabort = () => resolve()
  } catch {
    resolve()
  }
  return promise
}

/**
 * 清理指定漫画在离线队列中尚未回写的所有残留动作（避免重连后向已删除漫画回写脏数据）
 */
export async function removeOfflineActionsForComic(
  source: string,
  sourceId: string,
): Promise<void> {
  const db = await openOfflineDb()
  if (!db || !source || !sourceId) return

  const { promise, resolve } = Promise.withResolvers<void>()
  try {
    const tx = db.transaction(STORE_ACTIONS, 'readwrite')
    const store = tx.objectStore(STORE_ACTIONS)
    const req = store.getAll()
    req.onsuccess = () => {
      const records = (req.result as OfflineActionRecord[]) || []
      for (const r of records) {
        const payload = r.payload as Record<string, unknown> | undefined
        if (
          payload &&
          payload.source === source &&
          payload.sourceId === sourceId &&
          r.id !== undefined
        ) {
          store.delete(r.id)
        }
      }
    }
    req.onerror = () => resolve()
    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
    tx.onabort = () => resolve()
  } catch {
    resolve()
  }
  return promise
}

/* ---------------- 3. 离线事务记账队列 ---------------- */

/**
 * 向离线事务队列推入待同步操作
 */
export async function enqueueOfflineAction(action: {
  type: OfflineActionType
  payload: Record<string, unknown>
  userId?: string
}): Promise<number | null> {
  const db = await openOfflineDb()
  if (!db) return null

  const record: OfflineActionRecord = {
    type: action.type,
    payload: action.payload,
    userId: action.userId,
    timestamp: Date.now(),
  }

  const { promise, resolve } = Promise.withResolvers<number | null>()
  try {
    const tx = db.transaction(STORE_ACTIONS, 'readwrite')
    const store = tx.objectStore(STORE_ACTIONS)
    const req = store.add(record)

    req.onsuccess = () => {
      resolve(typeof req.result === 'number' ? req.result : null)
    }
    req.onerror = () => resolve(null)
    tx.onerror = () => resolve(null)
  } catch {
    resolve(null)
  }
  return promise
}

/**
 * 获取所有待回写的离线操作记录
 */
export async function getOfflineActions(): Promise<Required<OfflineActionRecord>[]> {
  const db = await openOfflineDb()
  if (!db) return []

  const { promise, resolve } = Promise.withResolvers<Required<OfflineActionRecord>[]>()
  try {
    const tx = db.transaction(STORE_ACTIONS, 'readonly')
    const store = tx.objectStore(STORE_ACTIONS)
    const req = store.getAll()

    req.onsuccess = () => {
      resolve((req.result as Required<OfflineActionRecord>[]) || [])
    }
    req.onerror = () => resolve([])
    tx.onerror = () => resolve([])
  } catch {
    resolve([])
  }
  return promise
}

/**
 * 删除已成功回写的离线操作记录
 */
export async function removeOfflineAction(id: number): Promise<void> {
  const db = await openOfflineDb()
  if (!db || typeof id !== 'number') return

  const { promise, resolve } = Promise.withResolvers<void>()
  try {
    const tx = db.transaction(STORE_ACTIONS, 'readwrite')
    const store = tx.objectStore(STORE_ACTIONS)
    store.delete(id)

    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
    tx.onabort = () => resolve()
  } catch {
    resolve()
  }
  return promise
}

/**
 * 单事务批量删除多条已回写或已被覆盖的离线操作记录
 */
export async function removeOfflineActions(ids: number[]): Promise<void> {
  if (ids.length === 0) return
  if (ids.length === 1) {
    await removeOfflineAction(ids[0]!)
    return
  }
  const db = await openOfflineDb()
  if (!db) return

  const { promise, resolve } = Promise.withResolvers<void>()
  try {
    const tx = db.transaction(STORE_ACTIONS, 'readwrite')
    const store = tx.objectStore(STORE_ACTIONS)
    for (const id of ids) {
      if (typeof id === 'number') store.delete(id)
    }

    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
    tx.onabort = () => resolve()
  } catch {
    resolve()
  }
  return promise
}

/**
 * 清空所有离线操作记录
 */
export async function clearOfflineActions(): Promise<void> {
  const db = await openOfflineDb()
  if (!db) return

  const { promise, resolve } = Promise.withResolvers<void>()
  try {
    const tx = db.transaction(STORE_ACTIONS, 'readwrite')
    const store = tx.objectStore(STORE_ACTIONS)
    store.clear()

    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
    tx.onabort = () => resolve()
  } catch {
    resolve()
  }
  return promise
}

/**
 * 按用户身份精准清除离线书架快照、漫画详情缓存与待同步动作（供显式登出清理隐私元数据使用）。
 * 仅删除目标用户命名空间（馆长登出同步覆盖缺省 `default` 桶），不影响同设备其他用户的离线缓存。
 */
export function purgeUserOfflineMetadata(userId?: string, role?: string): Promise<void> {
  if (!isIndexedDbSupported()) return Promise.resolve()

  return openOfflineDb().then((db) => {
    if (!db) return

    const fallback = role === 'admin' ? 'curator' : normalizeStorageUserKey(role)
    const userKey = normalizeStorageUserKey(userId, fallback)
    const keysToPurge =
      role === 'admin' || userKey === 'curator'
        ? new Set([userKey, 'curator', 'default'])
        : new Set([userKey])

    const { promise, resolve } = Promise.withResolvers<void>()
    let settled = false
    const hasKeyRange =
      typeof IDBKeyRange !== 'undefined' && typeof IDBKeyRange.bound === 'function'
    let pending = hasKeyRange ? 2 : 3

    const finishStep = () => {
      pending -= 1
      if (pending <= 0 && !settled) {
        settled = true
        resolve()
      }
    }
    const abortResolve = () => {
      if (!settled) {
        settled = true
        resolve()
      }
    }

    try {
      const tx = db.transaction([STORE_SHELF, STORE_DETAILS, STORE_ACTIONS], 'readwrite')
      const shelfStore = tx.objectStore(STORE_SHELF)
      const detailStore = tx.objectStore(STORE_DETAILS)
      const actionStore = tx.objectStore(STORE_ACTIONS)

      for (const k of keysToPurge) {
        shelfStore.delete(`shelf_${k}`)
        if (hasKeyRange) {
          detailStore.delete(IDBKeyRange.bound(`${k}/`, `${k}/\uffff`))
        }
      }

      if (!hasKeyRange) {
        const detailsReq = detailStore.getAll()
        detailsReq.onsuccess = () => {
          const records = (detailsReq.result as CachedComicDetailRecord[]) || []
          for (const r of records) {
            for (const k of keysToPurge) {
              if (r.key.startsWith(`${k}/`)) {
                detailStore.delete(r.key)
                break
              }
            }
          }
          finishStep()
        }
        detailsReq.onerror = () => finishStep()
      }

      const actionsReq = actionStore.getAll()
      actionsReq.onsuccess = () => {
        const records = (actionsReq.result as OfflineActionRecord[]) || []
        for (const r of records) {
          const actionUserKey = normalizeStorageUserKey(r.userId, fallback)
          if (keysToPurge.has(actionUserKey) && r.id !== undefined) {
            actionStore.delete(r.id)
          }
        }
        finishStep()
      }
      actionsReq.onerror = () => finishStep()

      tx.oncomplete = () => finishStep()
      tx.onerror = () => abortResolve()
      tx.onabort = () => abortResolve()
    } catch {
      abortResolve()
    }
    return promise
  })
}

/**
 * 彻底清空所有离线元数据数据库
 */
export async function clearAllMetadataDb(): Promise<void> {
  openEpoch += 1
  if (dbInstance) {
    dbInstance.close()
    dbInstance = null
  }
  dbOpeningPromise = null

  if (!isIndexedDbSupported()) return

  const { promise, resolve } = Promise.withResolvers<void>()
  try {
    const req = indexedDB.deleteDatabase(DB_NAME)
    req.onsuccess = () => resolve()
    req.onerror = () => resolve()
    req.onblocked = () => resolve()
  } catch {
    resolve()
  }
  return promise
}
