import { describe, expect, it, beforeEach, vi } from 'vite-plus/test'
import * as compactDetail from '@/utils/compactDetail'
import {
  openOfflineDb,
  saveShelfSnapshot,
  getShelfSnapshot,
  saveComicDetail,
  getComicDetail,
  getAllCachedComicDetails,
  enqueueOfflineAction,
  getOfflineActions,
  removeOfflineAction,
  clearOfflineActions,
  deleteCachedComicDetail,
  removeOfflineActionsForComic,
  purgeUserOfflineMetadata,
  clearAllMetadataDb,
} from '@/utils/offlineDb'
import type { ComicDetail, LibrarySummary } from '@/types'

class MockIDBRequest {
  result: unknown = null
  error: unknown = null
  onsuccess: ((ev?: unknown) => void) | null = null
  onerror: ((ev?: unknown) => void) | null = null
  onupgradeneeded: ((ev?: unknown) => void) | null = null
}

class MockIDBObjectStore {
  name: string
  keyPath: string
  autoIncrement: boolean
  data: Map<unknown, unknown> = new Map()
  autoId = 1

  constructor(name: string, options?: { keyPath?: string; autoIncrement?: boolean }) {
    this.name = name
    this.keyPath = options?.keyPath || 'id'
    this.autoIncrement = Boolean(options?.autoIncrement)
  }

  put(value: Record<string, unknown>) {
    const key = value[this.keyPath]
    this.data.set(key, JSON.parse(JSON.stringify(value)))
    const req = new MockIDBRequest()
    queueMicrotask(() => {
      req.result = key
      req.onsuccess?.({ target: req })
    })
    return req
  }

  add(value: Record<string, unknown>) {
    let key = value[this.keyPath]
    let storedValue = value
    if (this.autoIncrement) {
      key = this.autoId++
      storedValue = { ...value, [this.keyPath]: key }
    }
    this.data.set(key, JSON.parse(JSON.stringify(storedValue)))
    const req = new MockIDBRequest()
    queueMicrotask(() => {
      req.result = key
      req.onsuccess?.({ target: req })
    })
    return req
  }

  get(key: unknown) {
    const val = this.data.get(key)
    const req = new MockIDBRequest()
    queueMicrotask(() => {
      req.result = val ? JSON.parse(JSON.stringify(val)) : undefined
      req.onsuccess?.({ target: req })
    })
    return req
  }

  getAll() {
    const list = Array.from(this.data.values()).map((v) => JSON.parse(JSON.stringify(v)))
    const req = new MockIDBRequest()
    queueMicrotask(() => {
      req.result = list
      req.onsuccess?.({ target: req })
    })
    return req
  }

  delete(key: unknown) {
    if (typeof key === 'object' && key !== null && 'lower' in key && 'upper' in key) {
      const range = key as {
        lower: string
        upper: string
        lowerOpen?: boolean
        upperOpen?: boolean
      }
      for (const existingKey of Array.from(this.data.keys())) {
        if (typeof existingKey !== 'string') continue
        const aboveLower = range.lowerOpen ? existingKey > range.lower : existingKey >= range.lower
        const belowUpper = range.upperOpen ? existingKey < range.upper : existingKey <= range.upper
        if (aboveLower && belowUpper) {
          this.data.delete(existingKey)
        }
      }
    } else {
      this.data.delete(key)
    }
    const req = new MockIDBRequest()
    queueMicrotask(() => {
      req.result = undefined
      req.onsuccess?.({ target: req })
    })
    return req
  }

  clear() {
    this.data.clear()
    const req = new MockIDBRequest()
    queueMicrotask(() => {
      req.result = undefined
      req.onsuccess?.({ target: req })
    })
    return req
  }

  count() {
    const req = new MockIDBRequest()
    queueMicrotask(() => {
      req.result = this.data.size
      req.onsuccess?.({ target: req })
    })
    return req
  }

  createIndex() {
    return {}
  }

  index() {
    return {
      openCursor: () => {
        const req = new MockIDBRequest()
        queueMicrotask(() => {
          req.result = null
          req.onsuccess?.({ target: req })
        })
        return req
      },
    }
  }
}

class MockIDBTransaction {
  db: MockIDBDatabase
  stores: string[]
  mode: string
  oncomplete: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null

  constructor(db: MockIDBDatabase, stores: string | string[], mode = 'readonly') {
    this.db = db
    this.stores = Array.isArray(stores) ? stores : [stores]
    this.mode = mode

    queueMicrotask(() => {
      this.oncomplete?.()
    })
  }

  objectStore(name: string) {
    return this.db.stores.get(name)!
  }
}

class MockIDBDatabase {
  name: string
  version: number
  stores: Map<string, MockIDBObjectStore> = new Map()
  objectStoreNames: { contains: (n: string) => boolean }
  onversionchange: (() => void) | null = null
  onclose: (() => void) | null = null

  constructor(name: string, version: number) {
    this.name = name
    this.version = version
    this.objectStoreNames = {
      contains: (n: string) => this.stores.has(n),
    }
  }

  createObjectStore(name: string, options?: { keyPath?: string; autoIncrement?: boolean }) {
    const store = new MockIDBObjectStore(name, options)
    this.stores.set(name, store)
    return store
  }

  transaction(storeNames: string | string[], mode?: string) {
    return new MockIDBTransaction(this, storeNames, mode)
  }

  close() {}
}

const mockDatabases = new Map<string, MockIDBDatabase>()

const mockIndexedDB = {
  open(name: string, version = 1) {
    const req = new MockIDBRequest()
    queueMicrotask(() => {
      let db = mockDatabases.get(name)
      const oldVersion = db ? db.version : 0
      if (!db) {
        db = new MockIDBDatabase(name, version)
        mockDatabases.set(name, db)
      }
      req.result = db
      if (version > oldVersion) {
        const event = { oldVersion, newVersion: version }
        req.onupgradeneeded?.(event)
      }
      req.onsuccess?.({ target: req })
    })
    return req
  },
  deleteDatabase(name: string) {
    mockDatabases.delete(name)
    const req = new MockIDBRequest()
    queueMicrotask(() => {
      req.result = undefined
      req.onsuccess?.({ target: req })
    })
    return req
  },
}

function makeMockDetail(sourceId: string): ComicDetail {
  return {
    meta: {
      source: 'jm',
      source_id: sourceId,
      display_id: sourceId,
      title: `Comic ${sourceId}`,
      authors: ['Author 1'],
      works: [],
      actors: [],
      tags: ['Tag1'],
      description: 'Desc',
      uploader: null,
      page_count: 10,
      cover_count: 1,
      cover_indices: [],
      pages: [],
      chapters: [],
      views: '0',
      likes: '0',
      comment_count: 0,
      favorite: false,
      hidden_from_guest: false,
      source_url: '',
      published_at: '',
      updated_at: '',
      imported_at: '',
      last_checked_at: '',
      raw: {},
    },
    cached_pages: 5,
    cache_complete: false,
    cover_paths: ['/cover.jpg'],
  }
}

describe('offlineDb utils', () => {
  beforeEach(async () => {
    ;(globalThis as unknown as { indexedDB: unknown }).indexedDB = mockIndexedDB
    await clearAllMetadataDb()
  })

  it('saves and retrieves shelf snapshots for a user', async () => {
    const mockItems: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: '123',
        display_id: '123',
        title: 'Title 123',
        authors: ['Author A'],
        works: [],
        actors: [],
        tags: ['Tag A'],
        page_count: 20,
        cover_count: 1,
        cover_paths: ['/cover.jpg'],
        cached_pages: 20,
        views: '100',
        likes: '10',
        favorite: true,
        hidden_from_guest: false,
        uploaded_at: '2026-01-01',
        published_at: '2026-01-01',
        updated_at: '2026-01-01',
        imported_at: '2026-01-01',
      },
    ]

    await saveShelfSnapshot('user-1', {
      items: mockItems,
      facets: null,
    })

    const retrieved = await getShelfSnapshot('user-1')
    expect(retrieved).not.toBeNull()
    expect(retrieved?.items).toHaveLength(1)
    expect(retrieved?.items[0]?.title).toBe('Title 123')
  })

  it('restricts cross-key snapshot fallback to explicit curator key and isolates default/direct keys', async () => {
    const mockItems: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: '123',
        display_id: '123',
        title: 'Title 123',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        page_count: 20,
        cover_count: 1,
        cover_paths: ['/cover.jpg'],
        cached_pages: 20,
        views: '100',
        likes: '10',
        favorite: true,
        hidden_from_guest: true,
        uploaded_at: '2026-01-01',
        published_at: '2026-01-01',
        updated_at: '2026-01-01',
        imported_at: '2026-01-01',
      },
    ]

    await saveShelfSnapshot('legacy-owner', {
      items: mockItems,
      facets: null,
    })

    // Unauthenticated ('') / direct-pass keys MUST NOT fall back to other users' snapshots
    expect(await getShelfSnapshot('')).toBeNull()
    expect(await getShelfSnapshot('default')).toBeNull()
    expect(await getShelfSnapshot('direct:jm:123')).toBeNull()

    // Explicit curator key retains fallback recovery
    const curatorRecovered = await getShelfSnapshot('curator')
    expect(curatorRecovered).not.toBeNull()
    expect(curatorRecovered?.items).toHaveLength(1)
    expect(curatorRecovered?.items[0]?.title).toBe('Title 123')
  })

  it('retrieves all cached comic details with curator allowlist isolation', async () => {
    const detail1 = makeMockDetail('comic-1')
    const detail2 = makeMockDetail('comic-2')
    detail2.meta.hidden_from_guest = true
    await saveComicDetail('curator', detail1)
    await saveComicDetail('curator', detail2)

    const curatorAll = await getAllCachedComicDetails('curator')
    expect(curatorAll).toHaveLength(2)

    // Unauthenticated ('') and direct-pass keys MUST NOT read curator details
    expect(await getAllCachedComicDetails('')).toHaveLength(0)
    expect(await getAllCachedComicDetails('direct:jm:comic-1')).toHaveLength(0)
  })

  it('saves and retrieves comic details with strict curator allowlist and direct-pass single-book scope', async () => {
    const detail = makeMockDetail('comic-999')
    detail.meta.hidden_from_guest = true
    await saveComicDetail('curator', detail)

    const retrieved = await getComicDetail('curator', 'jm', 'comic-999')
    expect(retrieved).not.toBeNull()
    expect(retrieved?.meta.title).toBe('Comic comic-999')

    // Empty ('default') and direct-pass keys MUST NOT fall back to curator details
    expect(await getComicDetail('', 'jm', 'comic-999')).toBeNull()
    expect(await getComicDetail('direct:jm:comic-999', 'jm', 'comic-999')).toBeNull()
    expect(await getComicDetail('direct:jm:other', 'jm', 'comic-999')).toBeNull()

    // Direct-pass user can only read its own non-hidden cached comic and never another comic
    const publicDetail = makeMockDetail('comic-allowed')
    await saveComicDetail('direct:jm:comic-allowed', publicDetail)
    const ownDetail = await getComicDetail('direct:jm:comic-allowed', 'jm', 'comic-allowed')
    expect(ownDetail?.meta.title).toBe('Comic comic-allowed')
    expect(await getComicDetail('direct:jm:comic-other', 'jm', 'comic-allowed')).toBeNull()
  })

  it('enqueues, reads, and deletes offline action records', async () => {
    const actionId = await enqueueOfflineAction({
      type: 'reading_progress',
      payload: { source: 'jm', sourceId: '123', page: 5 },
    })

    expect(typeof actionId).toBe('number')
    expect(actionId).toBeDefined()

    const actions = await getOfflineActions()
    expect(actions).toHaveLength(1)
    expect(actions[0]?.type).toBe('reading_progress')
    expect(actions[0]?.payload.page).toBe(5)

    await removeOfflineAction(actionId as number)
    const afterRemove = await getOfflineActions()
    expect(afterRemove).toHaveLength(0)
  })

  it('clears all offline actions cleanly', async () => {
    await enqueueOfflineAction({
      type: 'favorite',
      payload: { source: 'jm', sourceId: '123', favorite: true },
    })
    await enqueueOfflineAction({
      type: 'reading_progress',
      payload: { source: 'jm', sourceId: '123', page: 2 },
    })

    const actions = await getOfflineActions()
    expect(actions.length).toBe(2)

    await clearOfflineActions()
    const cleared = await getOfflineActions()
    expect(cleared.length).toBe(0)
  })

  it('deletes cached comic detail and removes associated offline actions on comic removal', async () => {
    // 1. Store detail for comic
    const detail = {
      meta: {
        source: 'jm',
        source_id: 'comic-to-delete',
        title: 'Delete Me',
        display_id: 'comic-to-delete',
        page_count: 10,
        authors: [],
        works: [],
        actors: [],
        tags: [],
        cover_indices: [1],
        cover_count: 1,
        pages: [],
        chapters: [],
      },
      cached_pages: 10,
      cache_complete: true,
      cover_paths: [],
    } as unknown as ComicDetail
    await saveComicDetail('curator', detail)
    const fetchedBefore = await getComicDetail('curator', 'jm', 'comic-to-delete')
    expect(fetchedBefore?.meta?.title).toBe('Delete Me')

    // 2. Queue actions for this comic and another comic
    await enqueueOfflineAction({
      type: 'favorite',
      payload: { source: 'jm', sourceId: 'comic-to-delete', favorite: true },
    })
    await enqueueOfflineAction({
      type: 'favorite',
      payload: { source: 'jm', sourceId: 'comic-other', favorite: true },
    })

    // 3. Perform delete
    await deleteCachedComicDetail('jm', 'comic-to-delete')
    await removeOfflineActionsForComic('jm', 'comic-to-delete')

    // 4. Assert detail is gone and actions for deleted comic are removed
    const fetchedAfter = await getComicDetail('curator', 'jm', 'comic-to-delete')
    expect(fetchedAfter).toBeNull()

    const remainingActions = await getOfflineActions()
    expect(remainingActions.length).toBe(1)
    const firstPayload = remainingActions[0]?.payload as Record<string, unknown> | undefined
    expect(firstPayload?.sourceId).toBe('comic-other')
  })

  it('prevents guest users from accessing hidden_from_guest comics and falling back to curator shelf', async () => {
    // 1. Curator has a snapshot with normal and hidden comics
    const curatorItems: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: 'comic-public',
        title: 'Public Comic',
        display_id: 'comic-public',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        page_count: 10,
        cached_pages: 10,
        cover_count: 1,
        cover_paths: [],
        views: '0',
        likes: '0',
        favorite: false,
        hidden_from_guest: false,
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '',
      },
      {
        source: 'jm',
        source_id: 'comic-hidden',
        title: 'Hidden Comic',
        display_id: 'comic-hidden',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        page_count: 10,
        cached_pages: 10,
        cover_count: 1,
        cover_paths: [],
        views: '0',
        likes: '0',
        favorite: false,
        hidden_from_guest: true,
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '',
      },
    ]
    await saveShelfSnapshot('curator', { items: curatorItems, facets: null })

    // Guest should NOT fall back to curator snapshot
    const guestEmptySnapshot = await getShelfSnapshot('guest:user-123')
    expect(guestEmptySnapshot).toBeNull()

    // 2. If guest has a snapshot, hidden_from_guest items are filtered out
    await saveShelfSnapshot('guest:user-123', { items: curatorItems, facets: null })
    const guestSnapshot = await getShelfSnapshot('guest:user-123')
    expect(guestSnapshot).not.toBeNull()
    expect(guestSnapshot?.items).toHaveLength(1)
    expect(guestSnapshot?.items[0]?.source_id).toBe('comic-public')

    // 3. Guest cannot fetch hidden comic detail directly or via fallback
    const hiddenDetail = makeMockDetail('comic-hidden')
    hiddenDetail.meta.hidden_from_guest = true
    await saveComicDetail('curator', hiddenDetail)

    const guestFetchHidden = await getComicDetail('guest:user-123', 'jm', 'comic-hidden')
    expect(guestFetchHidden).toBeNull()

    // Guest also cannot fallback to curator public comic if not cached for guest
    const guestFetchPublic = await getComicDetail('guest:user-123', 'jm', 'comic-public')
    expect(guestFetchPublic).toBeNull()

    // 4. getAllCachedComicDetails for guest excludes hidden comics and does not cross-tenant fallback
    const guestAll = await getAllCachedComicDetails('guest:user-123')
    expect(guestAll).toHaveLength(0)
  })

  it('rejects saving shelf snapshots for direct-pass user keys and keeps DB_VERSION at 1', async () => {
    const db = await openOfflineDb()
    expect(db?.version).toBe(1)

    await saveShelfSnapshot('direct:jm:42', {
      items: [],
      facets: null,
    })

    const rawDb = mockDatabases.get('comic-shelf-meta')
    const shelfStore = rawDb?.stores.get('shelf_snapshots')
    expect(shelfStore?.data.has('shelf_direct:jm:42')).toBe(false)
  })

  it('closes late IDB handle cleanly if onsuccess fires after onblocked', async () => {
    await clearAllMetadataDb()
    const closeSpy = vi.fn<() => void>()
    const lateDb = {
      close: closeSpy,
      onversionchange: null,
      onclose: null,
    } as unknown as IDBDatabase
    const req = new MockIDBRequest() as MockIDBRequest & { onblocked?: (() => void) | null }

    const prevIdb = globalThis.indexedDB
    ;(globalThis as unknown as { indexedDB: unknown }).indexedDB = {
      open: () => {
        queueMicrotask(() => {
          req.onblocked?.()
          req.result = lateDb
          req.onsuccess?.({ target: req })
        })
        return req
      },
      deleteDatabase: (name: string) => mockIndexedDB.deleteDatabase(name),
    }

    try {
      const opened = await openOfflineDb()
      expect(opened).toBeNull()
      expect(closeSpy).toHaveBeenCalledTimes(1)
    } finally {
      ;(globalThis as unknown as { indexedDB: unknown }).indexedDB = prevIdb
    }
  })

  it('scopes deleteCachedComicDetail to a single user when targetUserId is provided without wiping curator cache', async () => {
    const detail = makeMockDetail('shared-101')
    await saveComicDetail('curator', detail)
    await saveComicDetail('guest:5', detail)

    await deleteCachedComicDetail('jm', 'shared-101', 'guest:5')

    expect(await getComicDetail('guest:5', 'jm', 'shared-101')).toBeNull()
    expect((await getComicDetail('curator', 'jm', 'shared-101'))?.meta.title).toBe(
      'Comic shared-101',
    )
  })

  it('closes a late openOfflineDb handle when clearAllMetadataDb runs mid-open', async () => {
    await clearAllMetadataDb()
    const closeSpy = vi.fn<() => void>()
    const lateDb = {
      close: closeSpy,
      onversionchange: null,
      onclose: null,
    } as unknown as IDBDatabase
    const req = new MockIDBRequest()

    const prevIdb = globalThis.indexedDB
    ;(globalThis as unknown as { indexedDB: unknown }).indexedDB = {
      open: () => req,
      deleteDatabase: (name: string) => mockIndexedDB.deleteDatabase(name),
    }

    try {
      const openPromise = openOfflineDb()
      await clearAllMetadataDb()

      req.result = lateDb
      req.onsuccess?.({ target: req })

      expect(await openPromise).toBeNull()
      expect(closeSpy).toHaveBeenCalledTimes(1)
    } finally {
      ;(globalThis as unknown as { indexedDB: unknown }).indexedDB = prevIdb
    }
  })

  it('persists compact ComicDetail records in IndexedDB while remaining backward-compatible with legacy full records', async () => {
    const detail = makeMockDetail('compact-99')
    detail.meta.chapters = [{ id: 'c1', index: 1, title: '第 1 话', page_count: 2, start: 1 }]
    detail.meta.pages = [
      { index: 1, file: '00001.webp', ext: '.webp', cached: true, chapter: 'c1', w: 800, h: 1450 },
      { index: 2, file: '00002.webp', ext: '.webp', cached: false, chapter: 'c1' },
    ]
    detail.meta.page_count = 2

    await saveComicDetail('curator', detail)

    const rawStore = mockDatabases.get('comic-shelf-meta')?.stores.get('comic_details')
    const stored = rawStore?.data.get('curator/jm/compact-99') as
      | { detail: { meta: Record<string, unknown> } }
      | undefined
    expect(stored?.detail.meta.pages).toBeUndefined()
    expect(stored?.detail.meta.pages_compact).toBeDefined()

    const restored = await getComicDetail('curator', 'jm', 'compact-99')
    expect(restored?.meta.pages).toEqual([
      { index: 1, file: '', ext: '.webp', cached: true, chapter: 'c1', w: 800, h: 1450 },
      { index: 2, file: '', ext: '.webp', cached: false, chapter: 'c1' },
    ])

    // Legacy uncompacted record already persisted before ADR 0043 still reads cleanly
    const legacyDetail = makeMockDetail('legacy-88')
    rawStore?.data.set('curator/jm/legacy-88', {
      key: 'curator/jm/legacy-88',
      source: 'jm',
      sourceId: 'legacy-88',
      detail: legacyDetail,
      timestamp: Date.now() - 10 * 60 * 1000,
    })
    const legacyRestored = await getComicDetail('curator', 'jm', 'legacy-88')
    expect(legacyRestored?.meta.source_id).toBe('legacy-88')
    expect(legacyRestored?.meta.pages).toEqual(legacyDetail.meta.pages)
    // Expired legacy record is self-compacted during background LRU touch
    const compactedLegacy = rawStore?.data.get('curator/jm/legacy-88') as
      | { detail: { meta: Record<string, unknown> } }
      | undefined
    expect(compactedLegacy?.detail.meta.pages).toBeUndefined()
    expect(compactedLegacy?.detail.meta.pages_compact).toBeDefined()
  })

  it('gracefully skips corrupt records when decode throws inside IndexedDB callbacks', async () => {
    await saveComicDetail('curator', makeMockDetail('healthy-1'))
    await saveComicDetail('curator', makeMockDetail('corrupt-1'))

    const origDecode = compactDetail.decodeCompactDetail
    const spy = vi.spyOn(compactDetail, 'decodeCompactDetail').mockImplementation((raw) => {
      if (raw?.meta?.source_id === 'corrupt-1') {
        throw new TypeError('corrupt idb payload')
      }
      return origDecode(raw)
    })
    try {
      await expect(getComicDetail('curator', 'jm', 'corrupt-1')).resolves.toBeNull()
      const all = await getAllCachedComicDetails('curator')
      expect(all.map((d) => d.meta.source_id)).toEqual(['healthy-1'])
    } finally {
      spy.mockRestore()
    }
  })

  it('purges only target user offline metadata via purgeUserOfflineMetadata (with and without IDBKeyRange)', async () => {
    const hiddenDetail = makeMockDetail('hidden-secret-999')
    hiddenDetail.meta.hidden_from_guest = true
    const guestDetail = makeMockDetail('guest-public-100')

    await saveShelfSnapshot('curator', { items: [], facets: null })
    await saveShelfSnapshot('guest:5', { items: [], facets: null })
    await saveComicDetail('curator', hiddenDetail)
    await saveComicDetail('guest:5', guestDetail)
    await enqueueOfflineAction({
      type: 'favorite',
      payload: { source: 'jm', sourceId: 'hidden-secret-999', favorite: true },
      userId: 'curator',
    })
    await enqueueOfflineAction({
      type: 'reading_progress',
      payload: { source: 'jm', sourceId: 'guest-public-100', page: 3 },
      userId: 'guest:5',
    })

    const prevKeyRange = (globalThis as unknown as { IDBKeyRange?: unknown }).IDBKeyRange
    ;(globalThis as unknown as { IDBKeyRange: unknown }).IDBKeyRange = {
      bound: (lower: string, upper: string) => ({
        lower,
        upper,
        lowerOpen: false,
        upperOpen: false,
      }),
    }
    try {
      await purgeUserOfflineMetadata('curator', 'admin')
    } finally {
      ;(globalThis as unknown as { IDBKeyRange?: unknown }).IDBKeyRange = prevKeyRange
    }

    const rawDb = mockDatabases.get('comic-shelf-meta')
    expect(rawDb?.stores.get('shelf_snapshots')?.data.has('shelf_curator')).toBe(false)
    expect(rawDb?.stores.get('comic_details')?.data.has('curator/jm/hidden-secret-999')).toBe(false)
    expect(await getShelfSnapshot('default')).toBeNull()
    expect(await getComicDetail('curator', 'jm', 'hidden-secret-999')).toBeNull()
    expect(await getShelfSnapshot('guest:5')).not.toBeNull()
    expect((await getComicDetail('guest:5', 'jm', 'guest-public-100'))?.meta.source_id).toBe(
      'guest-public-100',
    )
    const remainingActions = await getOfflineActions()
    expect(remainingActions).toHaveLength(1)
    expect(remainingActions[0]?.userId).toBe('guest:5')
  })
})
