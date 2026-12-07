/**
 * @file compactDetail.ts
 * @description 作品详情紧凑 JSON 载荷的无损编解码工具（ADR 0043）。
 *
 * 设计目标：
 * 1. 透明对接后端 `CompactComicDetail` / `ImportResult` 紧凑传输格式（`pages_compact` + `chapters_compact`），
 *    在 `src/api/` 出口处还原为标准 `ComicDetail`，保持全部业务视图与 Composable 零侵入；
 * 2. 复用同一套紧凑编码服务于 `offlineDb.ts`（IndexedDB 落盘压实、读取透明还原），
 *    消除 3.3 万页 `PageRecord[]` 的 structuredClone 卡顿与端侧存储膨胀，同时向下兼容旧全量记录；
 * 3. `dims` 游程编码 100% 逐页无损保留缺宽高、同宽高及逐页不同宽高的所有作品，绝不损失尺寸精度。
 */

import type { Chapter, ComicDetail, ComicMeta, ImportResult, PageRecord } from '@/types'

const CLIENT_RAW_KEYS = ['available_groups', 'selected_groups', 'groups_revision'] as const
const MAX_DECODABLE_PAGES = 1_000_000

/** 单段尺寸 RLE 条目：`number` 表示连续缺失宽高页数，`[w, h]` 为单页，`[w, h, count]` 为连续同尺寸页 */
export type CompactDimRun =
  | number
  | [number | null, number | null]
  | [number | null, number | null, number]

/** 紧凑章节元组：`[id, index, title, page_count, start, group?]` */
export type CompactChapterTuple =
  | [string, number, string, number, number]
  | [string, number, string, number, number, string]

/** 紧凑画页 RLE 载荷 */
export interface CompactPagesWire {
  n: number
  ext: Array<[string, number]>
  cached: Array<[number, number]>
  dims: CompactDimRun[]
  indices?: number[]
  chapter_rle?: Array<[string, number]>
}

/** 线缆/持久化紧凑元数据结构（保留全部标量字段在原位） */
export type CompactComicMetaWire = Omit<ComicMeta, 'pages' | 'chapters' | 'uploader'> & {
  uploader?: string | null
  pages?: PageRecord[]
  chapters?: Chapter[]
  chapters_compact?: CompactChapterTuple[]
  pages_compact?: CompactPagesWire
}

/** 线缆/持久化紧凑详情结构 */
export type CompactComicDetailWire = Omit<ComicDetail, 'meta'> & {
  meta: CompactComicMetaWire
}

/** 线缆紧凑导入结果结构 */
export type CompactImportResultWire = Omit<ImportResult, 'meta'> & {
  meta: CompactComicMetaWire
}

function appendDimRun(
  out: CompactDimRun[],
  w: number | null,
  h: number | null,
  count: number,
): void {
  if (w === null && h === null) {
    out.push(count)
  } else if (count === 1) {
    out.push([w, h])
  } else {
    out.push([w, h, count])
  }
}

function decodeChapters(raw: CompactComicMetaWire): Chapter[] {
  if (!Array.isArray(raw.chapters_compact)) {
    return Array.isArray(raw.chapters) ? raw.chapters : []
  }
  const rows = raw.chapters_compact
  const chapters: Chapter[] = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!Array.isArray(row) || row.length < 5) continue
    const ch: Chapter = {
      id: row[0],
      index: row[1],
      title: row[2],
      page_count: row[3],
      start: row[4],
    }
    if (row.length >= 6 && row[5] != null) {
      ch.group = row[5]
    }
    chapters.push(ch)
  }
  return chapters
}

function decodePages(pc: CompactPagesWire, chapters: Chapter[]): PageRecord[] {
  const rawN = Number.isFinite(pc.n) ? Math.trunc(pc.n) : 0
  const n = Math.min(MAX_DECODABLE_PAGES, Math.max(0, rawN))
  if (n === 0) return []

  const pages: PageRecord[] = []
  const extRuns = Array.isArray(pc.ext) ? pc.ext : []
  const cachedRanges = Array.isArray(pc.cached) ? pc.cached : []
  const dimRuns = Array.isArray(pc.dims) ? pc.dims : []
  const customIndices = Array.isArray(pc.indices) ? pc.indices : null
  const chapterRuns = Array.isArray(pc.chapter_rle) ? pc.chapter_rle : null

  let extIdx = 0
  let extRem = 0
  let curExt = ''

  let cachedIdx = 0

  let dimIdx = 0
  let dimRem = 0
  let curW: number | undefined
  let curH: number | undefined

  let chapRleIdx = 0
  let chapRleRem = 0
  let curChap = ''

  let chapIdx = 0
  const chapLen = chapters.length

  for (let pos = 0; pos < n; pos++) {
    while (extRem <= 0 && extIdx < extRuns.length) {
      const run = extRuns[extIdx++]
      if (!Array.isArray(run)) continue
      curExt = typeof run[0] === 'string' ? run[0] : ''
      extRem = Number.isFinite(run[1]) ? Math.trunc(run[1]) : 0
    }
    if (extRem > 0) {
      extRem--
    } else {
      curExt = ''
    }

    while (cachedIdx < cachedRanges.length) {
      const range = cachedRanges[cachedIdx]
      if (
        Array.isArray(range) &&
        typeof range[0] === 'number' &&
        Number.isFinite(range[0]) &&
        typeof range[1] === 'number' &&
        Number.isFinite(range[1]) &&
        pos <= range[1]
      ) {
        break
      }
      cachedIdx++
    }
    const isCached = cachedIdx < cachedRanges.length && pos >= cachedRanges[cachedIdx]![0]

    while (dimRem <= 0 && dimIdx < dimRuns.length) {
      const run = dimRuns[dimIdx++]
      if (typeof run === 'number') {
        curW = undefined
        curH = undefined
        dimRem = Number.isFinite(run) ? Math.trunc(run) : 0
      } else if (Array.isArray(run)) {
        curW = typeof run[0] === 'number' && Number.isFinite(run[0]) ? run[0] : undefined
        curH = typeof run[1] === 'number' && Number.isFinite(run[1]) ? run[1] : undefined
        dimRem =
          run.length >= 3
            ? typeof run[2] === 'number' && Number.isFinite(run[2])
              ? Math.trunc(run[2])
              : 1
            : 1
      }
    }
    if (dimRem > 0) {
      dimRem--
    } else {
      curW = undefined
      curH = undefined
    }

    const expectedIndex = pos + 1
    let chId = ''
    if (chapterRuns !== null) {
      while (chapRleRem <= 0 && chapRleIdx < chapterRuns.length) {
        const run = chapterRuns[chapRleIdx++]
        if (!Array.isArray(run)) continue
        curChap = typeof run[0] === 'string' ? run[0] : ''
        chapRleRem = Number.isFinite(run[1]) ? Math.trunc(run[1]) : 0
      }
      if (chapRleRem > 0) {
        chapRleRem--
      } else {
        curChap = ''
      }
      chId = curChap
    } else if (chapLen > 0) {
      while (
        chapIdx < chapLen &&
        expectedIndex >= chapters[chapIdx]!.start + chapters[chapIdx]!.page_count
      ) {
        chapIdx++
      }
      const ch = chapters[chapIdx]
      if (ch && ch.start <= expectedIndex) {
        chId = ch.id
      }
    }

    const index = customIndices ? (customIndices[pos] ?? expectedIndex) : expectedIndex
    const rec: PageRecord = {
      index,
      file: '',
      ext: curExt,
      cached: isCached,
      chapter: chId,
    }
    if (curW !== undefined) rec.w = curW
    if (curH !== undefined) rec.h = curH
    pages.push(rec)
  }

  return pages
}

/**
 * 将紧凑或标准 `ComicMeta` 透明还原为标准 `ComicMeta`。
 * 若输入已是标准结构（无 `pages_compact` / `chapters_compact`），零拷贝直接返回。
 *
 * @param raw 后端返回或 IndexedDB 读取的元数据对象
 * @returns 标准 `ComicMeta`
 */
function decodeCompactMeta(raw: CompactComicMetaWire | ComicMeta): ComicMeta {
  const wire = raw as CompactComicMetaWire
  if (!wire || (wire.pages_compact === undefined && wire.chapters_compact === undefined)) {
    return raw as ComicMeta
  }
  const chapters = decodeChapters(wire)
  const pages = wire.pages_compact
    ? decodePages(wire.pages_compact, chapters)
    : Array.isArray(wire.pages)
      ? wire.pages
      : []

  const { pages_compact: _pc, chapters_compact: _cc, ...rest } = wire
  return {
    ...rest,
    uploader: wire.uploader ?? null,
    raw: wire.raw ?? {},
    chapters,
    pages,
  }
}

/**
 * 将紧凑或标准 `ComicDetail` 透明还原为标准 `ComicDetail`。
 *
 * @param raw 后端返回或 IndexedDB 读取的作品详情对象
 * @returns 标准 `ComicDetail`
 */
export function decodeCompactDetail(raw: CompactComicDetailWire | ComicDetail): ComicDetail {
  const wire = raw as CompactComicDetailWire
  if (!wire?.meta) return raw as ComicDetail
  if (wire.meta.pages_compact === undefined && wire.meta.chapters_compact === undefined) {
    return raw as ComicDetail
  }
  return {
    ...wire,
    meta: decodeCompactMeta(wire.meta),
  }
}

/**
 * 将紧凑或标准 `ImportResult` 透明还原为标准 `ImportResult`。
 *
 * @param raw `POST /api/library/import` 返回的导入结果
 * @returns 标准 `ImportResult`
 */
export function decodeCompactImportResult(
  raw: CompactImportResultWire | ImportResult,
): ImportResult {
  const wire = raw as CompactImportResultWire
  if (!wire?.meta) return raw as ImportResult
  if (wire.meta.pages_compact === undefined && wire.meta.chapters_compact === undefined) {
    return raw as ImportResult
  }
  return {
    ...wire,
    meta: decodeCompactMeta(wire.meta),
  }
}

/**
 * 将标准 `ComicMeta` 无损压缩为紧凑结构，供 IndexedDB 持久化使用。
 * 若输入已处于紧凑形态，直接返回。
 *
 * @param meta 标准作品元数据
 * @returns 紧凑元数据载荷
 */
function encodeCompactMeta(meta: ComicMeta | CompactComicMetaWire): CompactComicMetaWire {
  const maybeWire = meta as CompactComicMetaWire
  if (maybeWire.pages_compact !== undefined) {
    return maybeWire
  }

  const std = meta as ComicMeta
  const pages = Array.isArray(std.pages) ? std.pages : []
  const chapters = Array.isArray(std.chapters) ? std.chapters : []
  const n = pages.length

  const extRuns: Array<[string, number]> = []
  const cachedRanges: Array<[number, number]> = []
  const dimsRuns: CompactDimRun[] = []
  const chapterRuns: Array<[string, number]> = []

  let curExt: string | null = null
  let curExtCount = 0
  let cachedStart = -1

  let hasCurDim = false
  let curW: number | null = null
  let curH: number | null = null
  let curDimCount = 0

  let curChap: string | null = null
  let curChapCount = 0

  let indicesCanonical = true
  let chapterMatches = true
  const chapLen = chapters.length
  let chapIdx = 0

  for (let pos = 0; pos < n; pos++) {
    const page = pages[pos]!
    const expectedIndex = pos + 1
    if (page.index !== expectedIndex) {
      indicesCanonical = false
    }

    const ch = page.chapter ?? ''
    if (chapterMatches) {
      if (chapLen === 0) {
        if (ch !== '') chapterMatches = false
      } else {
        while (
          chapIdx < chapLen &&
          expectedIndex >= chapters[chapIdx]!.start + chapters[chapIdx]!.page_count
        ) {
          chapIdx++
        }
        const chap = chapters[chapIdx]
        if (chap && chap.start <= expectedIndex) {
          if (ch !== chap.id) chapterMatches = false
        } else if (ch !== '') {
          chapterMatches = false
        }
      }
    }

    const ext = page.ext ?? ''
    if (ext === curExt) {
      curExtCount++
    } else {
      if (curExt !== null) extRuns.push([curExt, curExtCount])
      curExt = ext
      curExtCount = 1
    }

    if (ch === curChap) {
      curChapCount++
    } else {
      if (curChap !== null) chapterRuns.push([curChap, curChapCount])
      curChap = ch
      curChapCount = 1
    }

    if (page.cached) {
      if (cachedStart < 0) cachedStart = pos
    } else if (cachedStart >= 0) {
      cachedRanges.push([cachedStart, pos - 1])
      cachedStart = -1
    }

    const w = page.w ?? null
    const h = page.h ?? null
    if (hasCurDim && w === curW && h === curH) {
      curDimCount++
    } else {
      if (hasCurDim) appendDimRun(dimsRuns, curW, curH, curDimCount)
      hasCurDim = true
      curW = w
      curH = h
      curDimCount = 1
    }
  }

  if (curExt !== null) extRuns.push([curExt, curExtCount])
  if (curChap !== null) chapterRuns.push([curChap, curChapCount])
  if (cachedStart >= 0) cachedRanges.push([cachedStart, n - 1])
  if (hasCurDim) appendDimRun(dimsRuns, curW, curH, curDimCount)

  const pagesCompact: CompactPagesWire = {
    n,
    ext: extRuns,
    cached: cachedRanges,
    dims: dimsRuns,
  }
  if (!indicesCanonical) {
    pagesCompact.indices = pages.map((p) => p.index)
  }
  if (!chapterMatches || !indicesCanonical) {
    pagesCompact.chapter_rle = chapterRuns
  }

  const chaptersCompact: CompactChapterTuple[] = chapters.map((c) =>
    c.group != null
      ? [c.id, c.index, c.title, c.page_count, c.start, c.group]
      : [c.id, c.index, c.title, c.page_count, c.start],
  )

  const rawTrimmed: Record<string, unknown> = {}
  if (std.raw && typeof std.raw === 'object') {
    for (const key of CLIENT_RAW_KEYS) {
      if (Object.hasOwn(std.raw, key)) {
        rawTrimmed[key] = std.raw[key]
      }
    }
  }

  const { pages: _p, chapters: _c, raw: _r, ...rest } = std
  return {
    ...rest,
    raw: rawTrimmed,
    chapters_compact: chaptersCompact,
    pages_compact: pagesCompact,
  }
}

/**
 * 将标准 `ComicDetail` 无损压缩为紧凑详情，供 IndexedDB 持久化存储。
 *
 * @param detail 标准作品详情
 * @returns 紧凑详情载荷
 */
export function encodeCompactDetail(
  detail: ComicDetail | CompactComicDetailWire,
): CompactComicDetailWire {
  const maybeWire = detail as CompactComicDetailWire
  if (!maybeWire?.meta || maybeWire.meta.pages_compact !== undefined) {
    return maybeWire
  }
  return {
    ...detail,
    meta: encodeCompactMeta(detail.meta),
  }
}
