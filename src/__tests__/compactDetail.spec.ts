/**
 * @file compactDetail.spec.ts
 * @description 验证作品详情紧凑编码（ADR 0043）的无损往返、异构宽高/缺宽高保真、3.3 万页压缩比及 API/IDB 透明适配。
 */

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  decodeCompactDetail,
  decodeCompactImportResult,
  encodeCompactDetail,
  type CompactComicDetailWire,
  type CompactImportResultWire,
} from '@/utils/compactDetail'
import { api, clearApiCaches } from '@/api/client'
import type { Chapter, ComicDetail, PageRecord } from '@/types'

function buildBaseDetail(pages: PageRecord[], chapters: Chapter[] = []): ComicDetail {
  return {
    meta: {
      source: 'copymanga',
      source_id: 'demo-slug',
      display_id: 'COPY:demo-slug',
      title: '测试超长条漫',
      authors: ['作者甲'],
      works: [],
      actors: [],
      tags: ['長條', '熱血'],
      description: '简介',
      uploader: null,
      page_count: pages.length,
      published_at: '2025-01-01T00:00:00+00:00',
      updated_at: '2026-12-06T13:15:58+00:00',
      views: '393.1W',
      likes: '1.2W',
      comment_count: 10,
      favorite: true,
      hidden_from_guest: false,
      cover_count: 4,
      cover_indices: [],
      custom_pages: false,
      source_url: 'https://example.com/comic/demo-slug',
      pages,
      chapters,
      imported_at: '2025-01-01T00:00:00+00:00',
      last_checked_at: '2026-12-06T13:15:58+00:00',
      auto_update_interval_days: 15,
      last_auto_checked_at: '2026-12-06T13:15:58+00:00',
      raw: {
        available_groups: { default: '默认', tankobon: '单行本' },
        selected_groups: ['default'],
        groups_revision: '2026-12-06T13:15:58+00:00',
        image_domain: 'internal-only.example',
        chapters: [{ duplicated: true }],
      },
    },
    cached_pages: pages.filter((p) => p.cached).length,
    cache_complete: pages.length > 0 && pages.every((p) => p.cached),
    cover_paths: ['/api/library/copymanga/demo-slug/covers/1/file.webp'],
    mirrors: [],
  }
}

describe('compactDetail lossless codec', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    clearApiCaches()
  })

  it('round-trips heterogeneous, uniform, and missing page dimensions with 100% fidelity', () => {
    const chapters: Chapter[] = [
      { id: 'ch-1', index: 1, title: '第 1 话', page_count: 4, start: 1, group: 'default' },
      { id: 'ch-empty', index: 2, title: '空话占位', page_count: 0, start: 5, group: 'default' },
      { id: 'ch-3', index: 3, title: '第 3 话', page_count: 4, start: 5, group: 'tankobon' },
    ]
    const pages: PageRecord[] = [
      // Uniform run
      {
        index: 1,
        file: '00001.webp',
        ext: '.webp',
        cached: true,
        chapter: 'ch-1',
        w: 800,
        h: 1200,
      },
      {
        index: 2,
        file: '00002.webp',
        ext: '.webp',
        cached: true,
        chapter: 'ch-1',
        w: 800,
        h: 1200,
      },
      // Per-page distinct webtoon dimensions
      { index: 3, file: '00003.jpg', ext: '.jpg', cached: true, chapter: 'ch-1', w: 800, h: 2137 },
      { index: 4, file: '00004.jpg', ext: '.jpg', cached: true, chapter: 'ch-1', w: 1200, h: 1700 },
      // Uncached / missing dimensions
      { index: 5, file: '00001.webp', ext: '.webp', cached: false, chapter: 'ch-3' },
      { index: 6, file: '00002.webp', ext: '.webp', cached: false, chapter: 'ch-3' },
      // Cached legacy page without dimensions
      { index: 7, file: '00003.webp', ext: '.webp', cached: true, chapter: 'ch-3' },
      // Distinct final page
      { index: 8, file: '00004.png', ext: '.png', cached: true, chapter: 'ch-3', w: 1600, h: 1120 },
    ]
    const original = buildBaseDetail(pages, chapters)
    const compact = encodeCompactDetail(original)

    // Wire trims provider-internal raw keys while preserving the 3 frontend group keys
    expect(compact.meta.raw).toEqual({
      available_groups: { default: '默认', tankobon: '单行本' },
      selected_groups: ['default'],
      groups_revision: '2026-12-06T13:15:58+00:00',
    })
    expect(compact.meta.pages).toBeUndefined()
    expect(compact.meta.pages_compact?.indices).toBeUndefined()
    expect(compact.meta.pages_compact?.chapter_rle).toBeUndefined()

    const decoded = decodeCompactDetail(compact)
    expect(decoded.meta.chapters).toEqual(chapters)
    expect(decoded.meta.pages).toHaveLength(pages.length)
    for (let i = 0; i < pages.length; i++) {
      const exp = pages[i]!
      const act = decoded.meta.pages[i]!
      expect(act.index).toBe(exp.index)
      expect(act.ext).toBe(exp.ext)
      expect(act.cached).toBe(exp.cached)
      expect(act.chapter).toBe(exp.chapter)
      expect(act.w).toBe(exp.w)
      expect(act.h).toBe(exp.h)
    }
  })

  it('compresses a 33,000-page comic dramatically and restores every page accurately', () => {
    const nChaps = 500
    const pagesPerChap = 66
    const chapters: Chapter[] = []
    const pages: PageRecord[] = []
    let idx = 1
    for (let c = 0; c < nChaps; c++) {
      const cid = `00000000-0000-4000-8000-${String(c).padStart(12, '0')}`
      chapters.push({
        id: cid,
        index: c + 1,
        title: `第 ${c + 1} 话`,
        page_count: pagesPerChap,
        start: idx,
      })
      for (let p = 0; p < pagesPerChap; p++) {
        const isCached = c < 3
        pages.push({
          index: idx,
          file: `${String(p + 1).padStart(5, '0')}.webp`,
          ext: '.webp',
          cached: isCached,
          chapter: cid,
          ...(isCached ? { w: 800, h: 1400 + (p % 5) * 111 } : {}),
        })
        idx++
      }
    }

    const fullDetail = buildBaseDetail(pages, chapters)
    const fullBytes = JSON.stringify(fullDetail).length
    const compact = encodeCompactDetail(fullDetail)
    const compactBytes = JSON.stringify(compact).length

    expect(compactBytes).toBeLessThan(fullBytes / 80)

    const decoded = decodeCompactDetail(compact)
    expect(decoded.meta.pages).toHaveLength(33_000)
    expect(decoded.meta.chapters).toHaveLength(500)
    expect(decoded.meta.pages[0]).toMatchObject({
      index: 1,
      ext: '.webp',
      cached: true,
      chapter: chapters[0]!.id,
      w: 800,
      h: 1400,
    })
    expect(decoded.meta.pages[32_999]).toMatchObject({
      index: 33_000,
      ext: '.webp',
      cached: false,
      chapter: chapters[499]!.id,
    })
    expect(decoded.meta.pages[32_999]!.w).toBeUndefined()
  })

  it('handles non-canonical indices, mismatched chapters, empty comics, and legacy full payloads', () => {
    const weirdPages: PageRecord[] = [
      { index: 10, file: 'a.jpg', ext: '.jpg', cached: true, chapter: 'orphan-ch', w: 500, h: 700 },
      { index: 20, file: 'b.png', ext: '.png', cached: false, chapter: '' },
    ]
    const weirdDetail = buildBaseDetail(weirdPages, [])
    const compactWeird = encodeCompactDetail(weirdDetail)
    expect(compactWeird.meta.pages_compact?.indices).toEqual([10, 20])
    expect(compactWeird.meta.pages_compact?.chapter_rle).toEqual([
      ['orphan-ch', 1],
      ['', 1],
    ])
    const decodedWeird = decodeCompactDetail(compactWeird)
    expect(
      decodedWeird.meta.pages.map((p) => [p.index, p.chapter, p.ext, p.cached, p.w, p.h]),
    ).toEqual([
      [10, 'orphan-ch', '.jpg', true, 500, 700],
      [20, '', '.png', false, undefined, undefined],
    ])

    // Empty comic
    const emptyDetail = buildBaseDetail([], [])
    expect(decodeCompactDetail(encodeCompactDetail(emptyDetail)).meta.pages).toEqual([])

    // Legacy full payload passes through zero-copy
    expect(decodeCompactDetail(weirdDetail)).toBe(weirdDetail)
  })

  it('safely resets exhausted RLE runs and guards non-finite page counts on malformed payloads', () => {
    const truncated: CompactComicDetailWire = {
      meta: {
        ...buildBaseDetail([], []).meta,
        pages_compact: {
          n: 4,
          ext: [['.webp', 1]],
          cached: [[0, 0]],
          dims: [[800, 1200, 1]],
          chapter_rle: [['ch-1', 1]],
        },
        chapters_compact: [],
      },
      cached_pages: 1,
      cache_complete: false,
      cover_paths: [],
      mirrors: [],
    }
    delete truncated.meta.pages
    delete truncated.meta.chapters

    const decoded = decodeCompactDetail(truncated)
    expect(decoded.meta.pages).toEqual([
      { index: 1, file: '', ext: '.webp', cached: true, chapter: 'ch-1', w: 800, h: 1200 },
      { index: 2, file: '', ext: '', cached: false, chapter: '' },
      { index: 3, file: '', ext: '', cached: false, chapter: '' },
      { index: 4, file: '', ext: '', cached: false, chapter: '' },
    ])

    const nonFinite: CompactComicDetailWire = {
      ...truncated,
      meta: {
        ...truncated.meta,
        pages_compact: { n: Number.NaN, ext: [], cached: [], dims: [] },
      },
    }
    expect(decodeCompactDetail(nonFinite).meta.pages).toEqual([])

    // Malformed chapters_compact rows, invalid cached ranges, and non-numeric dims do not throw or poison runs
    const malformed = {
      ...truncated,
      meta: {
        ...truncated.meta,
        chapters_compact: [null, ['too-short'], ['c1', 1, 'ok', 4, 1]],
        pages_compact: {
          n: 4,
          ext: [['.webp', 4]],
          cached: [[], [0], [0, Number.NaN], [2, 3]],
          dims: [['bad', Number.NaN, 1], [800, null], 2],
        },
      },
    } as unknown as CompactComicDetailWire
    const decodedMalformed = decodeCompactDetail(malformed)
    expect(decodedMalformed.meta.chapters).toEqual([
      { id: 'c1', index: 1, title: 'ok', page_count: 4, start: 1 },
    ])
    expect(decodedMalformed.meta.pages).toEqual([
      { index: 1, file: '', ext: '.webp', cached: false, chapter: 'c1' },
      { index: 2, file: '', ext: '.webp', cached: false, chapter: 'c1', w: 800 },
      { index: 3, file: '', ext: '.webp', cached: true, chapter: 'c1' },
      { index: 4, file: '', ext: '.webp', cached: true, chapter: 'c1' },
    ])
  })

  it('decodes compact API responses transparently in api.detail and api.importComic', async () => {
    clearApiCaches()
    const chapters: Chapter[] = [{ id: 'c1', index: 1, title: '第 1 话', page_count: 2, start: 1 }]
    const wireDetail: CompactComicDetailWire = {
      meta: {
        source: 'jm',
        source_id: '555',
        display_id: 'JM555',
        title: '紧凑详情测试',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        description: '',
        page_count: 2,
        published_at: '',
        updated_at: '',
        views: '',
        likes: '',
        comment_count: 0,
        favorite: false,
        cover_count: 2,
        source_url: '',
        imported_at: '',
        last_checked_at: '',
        raw: {},
        chapters_compact: [['c1', 1, '第 1 话', 2, 1]],
        pages_compact: {
          n: 2,
          ext: [['.webp', 2]],
          cached: [[0, 0]],
          dims: [[900, 1300], 1],
        },
      },
      cached_pages: 1,
      cache_complete: false,
      cover_paths: ['/api/library/jm/555/covers/1/file.webp'],
      mirrors: [],
    }
    const wireImport: CompactImportResultWire = {
      meta: wireDetail.meta,
      from_cache: true,
      prefetched: 0,
      warnings: [],
    }

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(wireDetail), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(wireImport), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const detail = await api.detail('jm', '555')
    expect(detail.meta.uploader).toBeNull()
    expect(detail.meta.chapters).toEqual(chapters)
    expect(detail.meta.pages).toEqual([
      { index: 1, file: '', ext: '.webp', cached: true, chapter: 'c1', w: 900, h: 1300 },
      { index: 2, file: '', ext: '.webp', cached: false, chapter: 'c1' },
    ])

    const imported = await api.importComic({ source: 'jm', id: '555' })
    expect(imported.from_cache).toBe(true)
    expect(imported.meta.source_id).toBe('555')
    expect(imported.meta.pages).toHaveLength(2)
    expect(decodeCompactImportResult(wireImport).meta.pages[0]?.w).toBe(900)
  })
})
