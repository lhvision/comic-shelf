/**
 * @file useChapterPageInfo.ts
 * @description 章节详情页专用的章节上下文信息与翻话阅读辅助函数。
 *
 * 领域概念（GLOSSARY.md）：
 * 章节子路由详情（Chapter View）
 * 承载当前激活话的起止范围计算、阅读进度换算、相邻话导航及阅读器直达。
 */

import { computed, type Ref } from 'vue'
import { useRouter } from 'vue-router'
import { useEventListener } from '@vueuse/core'
import { useAuth } from '@/composables/useAuth'
import { toggleComicFavorite } from '@/composables/useComicDetailActions'
import { useHierarchicalNavigation } from '@/composables/useHierarchicalNavigation'
import { useLazyWebMCP } from '@/composables/useLazyWebMCP'
import type { Chapter, ComicDetail } from '@/types'

export interface UseChapterPageInfoOptions {
  /** 漫画渠道标识 */
  source: Ref<string>
  /** 漫画车号 ID */
  sourceId: Ref<string>
  /** 当前选中的章节 ID */
  chapterId: Ref<string>
  /** 章节列表 */
  chapters: Ref<Chapter[]>
  /** 漫画完整详情数据引用 */
  detail: Ref<ComicDetail | null>
  /** 上次阅读的全局页码进度 */
  lastReadPage: Ref<number>
  /** 是否正在缓存 */
  caching?: Ref<boolean>
  /** 正在缓存的章节 ID */
  runningChapterId?: Ref<string | null>
  /** 触发缓存章节函数 */
  cacheChapter?: (chapterId: string) => Promise<void>
  /** 上次阅读页码引用（可选，用于声明式 WebMCP 交互） */
  lastRead?: Ref<number>
}

const ACTIVE_DIALOG_OR_MENU_SELECTOR =
  'dialog[open], [role="dialog"]:not([popover]), [role="menu"]:not([popover])'
const OPEN_NON_HINT_POPOVER_SELECTOR = '[popover]:popover-open:not([popover="hint"])'

function hasBlockingOverlay(): boolean {
  if (typeof document === 'undefined') return false
  if (document.querySelector(ACTIVE_DIALOG_OR_MENU_SELECTOR)) return true
  try {
    return Boolean(document.querySelector(OPEN_NON_HINT_POPOVER_SELECTOR))
  } catch {
    // jsdom 等不支持 :popover-open 伪类的测试环境忽略选择器异常
    return false
  }
}

export function useChapterPageInfo(options: UseChapterPageInfoOptions) {
  const {
    source,
    sourceId,
    chapterId,
    chapters,
    detail,
    lastReadPage,
    caching,
    runningChapterId,
    cacheChapter,
  } = options
  const router = useRouter()
  const { userId } = useAuth()
  const { goToChapter: switchActiveChapter, goUpFromChapter } = useHierarchicalNavigation()

  const activeChapter = computed(() => chapters.value.find((c) => c.id === chapterId.value) ?? null)
  const activeIndex = computed(() => chapters.value.findIndex((c) => c.id === chapterId.value))
  const prevChapter = computed(() =>
    activeIndex.value > 0 ? (chapters.value[activeIndex.value - 1] ?? null) : null,
  )
  const nextChapter = computed(() =>
    activeIndex.value >= 0 ? (chapters.value[activeIndex.value + 1] ?? null) : null,
  )

  if (options.lastRead) {
    const lastReadRef = options.lastRead
    useLazyWebMCP(
      () => import('@/composables/useComicDetailWebMCP'),
      ({ useComicDetailWebMCP }) =>
        useComicDetailWebMCP({
          source,
          sourceId,
          detail,
          chapters,
          lastRead: lastReadRef,
          router,
          cacheChapter,
          activeChapterId: computed(() => activeChapter.value?.id),
          toggleFavorite: () =>
            toggleComicFavorite({
              source: source.value,
              sourceId: sourceId.value,
              detail,
              userId: userId.value,
            }),
        }),
    )
  }

  const isCurrentChapterCaching = computed(() => {
    if (!caching?.value) return false
    return !runningChapterId?.value || runningChapterId.value === activeChapter.value?.id
  })

  async function cacheCurrentChapter() {
    if (!activeChapter.value || !cacheChapter) return
    await cacheChapter(activeChapter.value.id)
  }

  function goToAlbum() {
    goUpFromChapter(source.value, sourceId.value)
  }

  const activeChapterCached = computed(() => {
    const pages = detail.value?.meta?.pages
    const ch = activeChapter.value
    if (!pages || !ch) return 0
    let cached = 0
    const startIdx = ch.start - 1
    const endIdx = startIdx + ch.page_count
    const isDenseSlice =
      ch.page_count > 0 &&
      startIdx >= 0 &&
      endIdx <= pages.length &&
      pages[startIdx]?.index === ch.start &&
      pages[endIdx - 1]?.index === ch.start + ch.page_count - 1

    if (isDenseSlice) {
      for (let i = startIdx; i < endIdx; i++) {
        if (pages[i]?.cached) cached++
      }
      return cached
    }

    for (let i = 0; i < pages.length; i++) {
      const p = pages[i]
      if (
        p &&
        (p.chapter === ch.id || (p.index >= ch.start && p.index < ch.start + ch.page_count))
      ) {
        if (p.cached) cached++
      }
    }
    return cached
  })

  const activeChapterTotal = computed(() => activeChapter.value?.page_count ?? 0)

  const chapterRange = computed(() => {
    const c = activeChapter.value
    if (!c || c.page_count <= 0) return ''
    const end = c.start + c.page_count - 1
    return `全书第 ${c.start}–${end} 页`
  })

  const isCurrentChapterLastRead = computed(() => {
    if (!activeChapter.value || lastReadPage.value < 1) return false
    const ch = activeChapter.value
    return lastReadPage.value >= ch.start && lastReadPage.value < ch.start + ch.page_count
  })

  const readChapterLabel = computed(() => {
    if (isCurrentChapterLastRead.value && activeChapter.value) {
      const localPage = lastReadPage.value - activeChapter.value.start + 1
      return `继续阅读 · 第 ${localPage} 页`
    }
    return '开始阅读本话'
  })

  function startReadingChapter() {
    const chapter = activeChapter.value
    if (!chapter) return
    const targetPage = isCurrentChapterLastRead.value ? lastReadPage.value : chapter.start
    void router.push({
      name: 'reader',
      params: { source: source.value, sourceId: sourceId.value, page: targetPage },
      query: { chapter: chapter.id },
    })
  }

  function goToChapter(id: string) {
    switchActiveChapter(source.value, sourceId.value, id)
  }

  function goPrev() {
    if (prevChapter.value) goToChapter(prevChapter.value.id)
  }

  function goNext() {
    if (!nextChapter.value) return
    goToChapter(nextChapter.value.id)
  }

  // 页面级全局快捷键：[ 上一话，] 下一话（修饰键、弹窗与输入框中静默豁免）
  useEventListener('keydown', (e: KeyboardEvent) => {
    // 忽略长按重复连发，防止高频切话导致路由队列拥堵
    if (e.repeat) return

    // 忽略带修饰键的浏览器/系统组合键（如 macOS Cmd+[ 为浏览器后退）
    if (e.metaKey || e.ctrlKey || e.altKey) return

    // 忽略活动对话框、非 popover 浮层或已展开的非 hint 原生 Popover，避免顶栏常驻关闭态 [popover][role="dialog"] 误拦截快捷键
    if (hasBlockingOverlay()) {
      return
    }

    const target = e.target as HTMLElement | null
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return
    }

    if (e.key === '[' && prevChapter.value) {
      e.preventDefault()
      goPrev()
    } else if (e.key === ']' && nextChapter.value) {
      e.preventDefault()
      goNext()
    }
  })

  return {
    activeChapter,
    activeIndex,
    prevChapter,
    nextChapter,
    activeChapterCached,
    activeChapterTotal,
    chapterRange,
    isCurrentChapterLastRead,
    isCurrentChapterCaching,
    readChapterLabel,
    cacheCurrentChapter,
    goToAlbum,
    startReadingChapter,
    goToChapter,
    goPrev,
    goNext,
  }
}
