import { computed, toValue, type MaybeRefOrGetter, type Ref } from 'vue'
import { clamp } from '@/utils/math'
import type { ComicDetail, Chapter, PageRecord } from '@/types'
import type { ReaderSettings } from '@/composables/useReaderSettings'
import type { IconName } from '@/components/icons'

export interface UseReaderPagingOptions {
  detail: Ref<ComicDetail | null>
  scopeId: Ref<string | null>
  settings: MaybeRefOrGetter<ReaderSettings> | ReaderSettings
  currentPage: Ref<number>
  currentGroupIndex: Ref<number>
}

/**
 * 阅读器分页计算、章节作用域映射与边界感知：
 * 负责分屏页码分组（1/2/4页）、全局页码与章内本地页码转换、上一话/下一话导航与边界探测。
 */
export function useReaderPaging(options: UseReaderPagingOptions) {
  const { detail, scopeId, settings, currentPage, currentGroupIndex } = options

  const currentSettings = computed(() => toValue(settings))

  const scopedChapter = computed<Chapter | null>(() => {
    if (!scopeId.value) return null
    const chs = detail.value?.meta.chapters ?? []
    return chs.find((c) => c.id === scopeId.value) ?? null
  })

  const scopedPages = computed<number[]>(() => {
    if (!detail.value) return []
    const c = scopedChapter.value
    if (!c) return Array.from({ length: detail.value.meta.page_count }, (_, i) => i + 1)
    const pages: number[] = []
    for (let p = c.start; p < c.start + c.page_count; p += 1) {
      pages.push(p)
    }
    return pages
  })

  /** O(1) 全局页号 -> PageRecord 映射（供阅读器按页读取 ext / w / h） */
  const pageRecordsMap = computed<Map<number, PageRecord>>(() => {
    const map = new Map<number, PageRecord>()
    const records = detail.value?.meta.pages
    if (records) {
      for (const rec of records) {
        map.set(rec.index, rec)
      }
    }
    return map
  })

  /** 自定义重装页后的缓存穿透版本（仅 custom_pages 且含 updated_at 时附带 ?v=） */
  const pageCacheVersion = computed<string | undefined>(() => {
    const meta = detail.value?.meta
    return meta?.custom_pages && meta.updated_at ? meta.updated_at : undefined
  })

  const total = computed(() => scopedPages.value.length)

  function clampToScope(page: number): number {
    const pages = scopedPages.value
    if (pages.length === 0) return 1
    return clamp(page, pages[0]!, pages[pages.length - 1]!)
  }

  const currentChapter = computed<Chapter | null>(() => {
    const chs = detail.value?.meta.chapters ?? []
    if (chs.length <= 1) return null
    const page = currentPage.value
    return chs.find((c) => page >= c.start && page < c.start + c.page_count) ?? null
  })

  const chapterLabel = computed(() => {
    const c = currentChapter.value
    return c ? `第 ${c.index} 話 · ${c.title}` : ''
  })

  const chapters = computed(() => detail.value?.meta.chapters ?? [])

  const currentChapterIndex = computed(() => {
    const cc = currentChapter.value
    return cc ? chapters.value.findIndex((c) => c.id === cc.id) : -1
  })

  const nextChapter = computed<Chapter | null>(() =>
    currentChapterIndex.value >= 0 ? (chapters.value[currentChapterIndex.value + 1] ?? null) : null,
  )

  const prevChapter = computed<Chapter | null>(() =>
    currentChapterIndex.value > 0 ? (chapters.value[currentChapterIndex.value - 1] ?? null) : null,
  )

  const pageGroups = computed<number[][]>(() => {
    const groups: number[][] = []
    const pages = scopedPages.value
    const ppv = currentSettings.value.pagesPerView
    for (let index = 0; index < pages.length; index += ppv) {
      groups.push(pages.slice(index, index + ppv))
    }
    return groups
  })

  const atChapterEnd = computed(() => {
    const c = currentChapter.value
    if (!c) return false
    const endPage = c.start + c.page_count - 1
    const group = pageGroups.value[currentGroupIndex.value]
    if (group && group.includes(endPage)) return true
    return currentPage.value >= endPage
  })

  const atChapterStart = computed(() => {
    const c = currentChapter.value
    if (!c) return false
    const startPage = c.start
    const group = pageGroups.value[currentGroupIndex.value]
    if (group && group.includes(startPage)) return true
    return currentPage.value <= startPage
  })

  const showEndCard = computed(() => {
    if (!detail.value || scopedPages.value.length === 0) return false
    if (scopedChapter.value === null) return true
    return !nextChapter.value
  })

  const orderedGroups = computed(() => {
    const withIndex = pageGroups.value.map((pages, index) => ({ pages, index }))
    return currentSettings.value.direction === 'rtl' && currentSettings.value.mode === 'horizontal'
      ? withIndex.toReversed()
      : withIndex
  })

  const isVertical = computed(() => currentSettings.value.mode !== 'horizontal')
  const rtlHorizontal = computed(
    () => currentSettings.value.mode === 'horizontal' && currentSettings.value.direction === 'rtl',
  )

  const prevIcon = computed<IconName>(() => {
    if (currentSettings.value.mode !== 'horizontal') return 'arrow-up'
    return currentSettings.value.direction === 'rtl' ? 'arrow-right' : 'arrow-left'
  })

  const nextIcon = computed<IconName>(() => {
    if (currentSettings.value.mode !== 'horizontal') return 'arrow-down'
    return currentSettings.value.direction === 'rtl' ? 'arrow-left' : 'arrow-right'
  })

  function toLocalPage(page: number): number {
    const c = scopedChapter.value
    return c ? page - c.start + 1 : page
  }

  const currentGroupLabel = computed(() => {
    if (scopedPages.value.length === 0) return '—'
    if (showEndCard.value && currentGroupIndex.value >= pageGroups.value.length) {
      return '完'
    }
    const group = pageGroups.value[currentGroupIndex.value]
    if (!group || group.length === 0) return '—'
    if (group.length === 1) return String(toLocalPage(group[0]!))
    return `${toLocalPage(group[0]!)}–${toLocalPage(group[group.length - 1]!)}`
  })

  const lastGroupIndex = computed(() => {
    const count = pageGroups.value.length
    if (count === 0) return 0
    return showEndCard.value ? count : count - 1
  })
  const atLastGroup = computed(() => currentGroupIndex.value >= lastGroupIndex.value)
  const atFinalPage = computed(() => {
    const pages = scopedPages.value
    return pages.length > 0 && currentPage.value >= pages[pages.length - 1]! && !nextChapter.value
  })

  function groupIndexForPage(page: number): number {
    const pages = scopedPages.value
    if (pages.length === 0) return 0
    const first = pages[0]!
    const last = pages[pages.length - 1]!
    const ppv = currentSettings.value.pagesPerView || 1
    const totalGroups = Math.max(0, Math.ceil(pages.length / ppv) - 1)

    if (page <= first) return 0
    if (page >= last) return totalGroups

    const idx = Math.floor((page - first) / ppv)
    return Math.min(idx, totalGroups)
  }

  function groupFirstPage(groupIndex: number): number {
    if (showEndCard.value && groupIndex >= pageGroups.value.length) {
      const pages = scopedPages.value
      return pages[pages.length - 1] ?? 1
    }
    return pageGroups.value[groupIndex]?.[0] ?? 1
  }

  function chapterShortLabel(c: Chapter): string {
    return c.title ? c.title : `第 ${c.index} 話`
  }

  return {
    scopedChapter,
    scopedPages,
    pageRecordsMap,
    pageCacheVersion,
    total,
    clampToScope,
    currentChapter,
    chapterLabel,
    chapterShortLabel,
    chapters,
    currentChapterIndex,
    nextChapter,
    prevChapter,
    atChapterEnd,
    atChapterStart,
    showEndCard,
    pageGroups,
    orderedGroups,
    isVertical,
    rtlHorizontal,
    prevIcon,
    nextIcon,
    toLocalPage,
    currentGroupLabel,
    lastGroupIndex,
    atLastGroup,
    atFinalPage,
    groupIndexForPage,
    groupFirstPage,
  }
}
