import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { effectScope, ref, type EffectScope } from 'vue'
import { useChapterPageInfo } from '@/composables/useChapterPageInfo'
import type { Chapter, ComicDetail } from '@/types'

const pushMock = vi.fn<(to: unknown) => Promise<unknown>>()
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return {
    ...actual,
    useRouter: () => ({
      push: pushMock,
    }),
  }
})

const switchActiveChapterMock =
  vi.fn<(source: string, sourceId: string, chapterId: string) => void>()
const goUpFromChapterMock = vi.fn<(source: string, sourceId: string) => void>()
vi.mock('@/composables/useHierarchicalNavigation', () => ({
  useHierarchicalNavigation: () => ({
    goToChapter: switchActiveChapterMock,
    goUpFromChapter: goUpFromChapterMock,
  }),
}))

describe('useChapterPageInfo.ts', () => {
  const chaptersData: Chapter[] = [
    { id: 'ch1', index: 1, title: '第一话', page_count: 10, start: 1 },
    { id: 'ch2', index: 2, title: '第二话', page_count: 15, start: 11 },
    { id: 'ch3', index: 3, title: '第三话', page_count: 20, start: 26 },
  ]

  const mockDetail = {
    source: 'jm',
    source_id: '123',
    title: '测试漫画',
    author: '测试作者',
    page_count: 45,
    cover_page: 1,
    cover_pages: [1],
    tags: [],
    from_cache: true,
    meta: {
      pages: [
        { index: 1, chapter: 'ch1', cached: true, file: '1.webp', ext: 'webp' },
        { index: 2, chapter: 'ch1', cached: true, file: '2.webp', ext: 'webp' },
        { index: 3, chapter: 'ch1', cached: false, file: '3.webp', ext: 'webp' },
        { index: 11, chapter: 'ch2', cached: true, file: '11.webp', ext: 'webp' },
        { index: 12, chapter: 'ch2', cached: false, file: '12.webp', ext: 'webp' },
      ],
      chapters: chaptersData,
    },
  } as unknown as ComicDetail

  const activeScopes: EffectScope[] = []

  function createPageInfo(options: Parameters<typeof useChapterPageInfo>[0]) {
    const scope = effectScope()
    activeScopes.push(scope)
    return scope.run(() => useChapterPageInfo(options))!
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    while (activeScopes.length > 0) {
      activeScopes.pop()?.stop()
    }
  })

  it('能准确定位 activeChapter、activeIndex 与前/后一话', () => {
    const source = ref('jm')
    const sourceId = ref('123')
    const chapterId = ref('ch2')
    const chapters = ref(chaptersData)
    const detail = ref(mockDetail)
    const lastReadPage = ref(0)

    const info = createPageInfo({
      source,
      sourceId,
      chapterId,
      chapters,
      detail,
      lastReadPage,
    })

    expect(info.activeChapter.value?.id).toBe('ch2')
    expect(info.activeIndex.value).toBe(1)
    expect(info.prevChapter.value?.id).toBe('ch1')
    expect(info.nextChapter.value?.id).toBe('ch3')
    expect(info.chapterRange.value).toBe('全书第 11–25 页')
  })

  it('正确统计当前话的画页总数与已缓存数', () => {
    const source = ref('jm')
    const sourceId = ref('123')
    const chapterId = ref('ch1')
    const chapters = ref(chaptersData)
    const detail = ref(mockDetail)
    const lastReadPage = ref(0)

    const info = createPageInfo({
      source,
      sourceId,
      chapterId,
      chapters,
      detail,
      lastReadPage,
    })

    expect(info.activeChapterTotal.value).toBe(10)
    // ch1 中 index 1, 2 cached=true, index 3 cached=false
    expect(info.activeChapterCached.value).toBe(2)
  })

  it('阅读进度在当前话区间时，计算相对页码并生成“继续阅读”文案', () => {
    const source = ref('jm')
    const sourceId = ref('123')
    const chapterId = ref('ch2') // start: 11, count: 15
    const chapters = ref(chaptersData)
    const detail = ref(mockDetail)
    const lastReadPage = ref(15) // 全局第 15 页，对应本话第 5 页 (15 - 11 + 1)

    const info = createPageInfo({
      source,
      sourceId,
      chapterId,
      chapters,
      detail,
      lastReadPage,
    })

    expect(info.isCurrentChapterLastRead.value).toBe(true)
    expect(info.readChapterLabel.value).toBe('继续阅读 · 第 5 页')

    // 点击继续阅读，跳转至 lastReadPage 所在全局页码
    info.startReadingChapter()
    expect(pushMock).toHaveBeenCalledWith({
      name: 'reader',
      params: { source: 'jm', sourceId: '123', page: 15 },
      query: { chapter: 'ch2' },
    })
  })

  it('阅读进度不在当前话时，文案为“开始阅读本话”并定位至首页', () => {
    const source = ref('jm')
    const sourceId = ref('123')
    const chapterId = ref('ch2') // start: 11
    const chapters = ref(chaptersData)
    const detail = ref(mockDetail)
    const lastReadPage = ref(2) // 还在 ch1

    const info = createPageInfo({
      source,
      sourceId,
      chapterId,
      chapters,
      detail,
      lastReadPage,
    })

    expect(info.isCurrentChapterLastRead.value).toBe(false)
    expect(info.readChapterLabel.value).toBe('开始阅读本话')

    // 跳转至 ch2 起始页 11
    info.startReadingChapter()
    expect(pushMock).toHaveBeenCalledWith({
      name: 'reader',
      params: { source: 'jm', sourceId: '123', page: 11 },
      query: { chapter: 'ch2' },
    })
  })

  it('当前章节不存在时 prevChapter/nextChapter 为 null 且 goNext/goPrev 不跳转', () => {
    const info = createPageInfo({
      source: ref('jm'),
      sourceId: ref('123'),
      chapterId: ref('missing-chapter'),
      chapters: ref(chaptersData),
      detail: ref(mockDetail),
      lastReadPage: ref(0),
    })

    expect(info.activeIndex.value).toBe(-1)
    expect(info.activeChapter.value).toBeNull()
    expect(info.prevChapter.value).toBeNull()
    expect(info.nextChapter.value).toBeNull()

    info.goPrev()
    info.goNext()
    info.startReadingChapter()
    expect(switchActiveChapterMock).not.toHaveBeenCalled()
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('goPrev 和 goNext 正确调度 goToChapter', () => {
    const source = ref('jm')
    const sourceId = ref('123')
    const chapterId = ref('ch2')
    const chapters = ref(chaptersData)
    const detail = ref(mockDetail)
    const lastReadPage = ref(0)

    const info = createPageInfo({
      source,
      sourceId,
      chapterId,
      chapters,
      detail,
      lastReadPage,
    })

    info.goPrev()
    expect(switchActiveChapterMock).toHaveBeenCalledWith('jm', '123', 'ch1')
    expect(info.readChapterLabel.value).toBe('开始阅读本话')

    info.goNext()
    expect(switchActiveChapterMock).toHaveBeenCalledWith('jm', '123', 'ch3')

    info.goToAlbum()
    expect(goUpFromChapterMock).toHaveBeenCalledWith('jm', '123')
  })

  it('页面级快捷键 [ 和 ] 支持切话，且严格遵守修饰键、弹窗与输入框豁免', () => {
    const scope = effectScope()
    scope.run(() => {
      const source = ref('jm')
      const sourceId = ref('123')
      const chapterId = ref('ch2')
      const chapters = ref(chaptersData)
      const detail = ref(mockDetail)
      const lastReadPage = ref(0)

      useChapterPageInfo({
        source,
        sourceId,
        chapterId,
        chapters,
        detail,
        lastReadPage,
      })

      // 1. 按 [ 触发上一话并调用 preventDefault
      const prevEvt = new KeyboardEvent('keydown', { key: '[', cancelable: true })
      window.dispatchEvent(prevEvt)
      expect(switchActiveChapterMock).toHaveBeenCalledWith('jm', '123', 'ch1')
      expect(prevEvt.defaultPrevented).toBe(true)
      switchActiveChapterMock.mockClear()

      // 2. 按 ] 触发下一话并调用 preventDefault
      const nextEvt = new KeyboardEvent('keydown', { key: ']', cancelable: true })
      window.dispatchEvent(nextEvt)
      expect(switchActiveChapterMock).toHaveBeenCalledWith('jm', '123', 'ch3')
      expect(nextEvt.defaultPrevented).toBe(true)
      switchActiveChapterMock.mockClear()

      // 3. 修饰键 (Cmd+[ / Ctrl+[ / Alt+[) 必须静默豁免，防止 macOS 后退冲突
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: '[', metaKey: true, cancelable: true }),
      )
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: '[', ctrlKey: true, cancelable: true }),
      )
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: ']', altKey: true, cancelable: true }),
      )
      expect(switchActiveChapterMock).not.toHaveBeenCalled()

      // 4. 输入框内按键静默豁免
      const input = document.createElement('input')
      document.body.appendChild(input)
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true }),
      )
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }),
      )
      expect(switchActiveChapterMock).not.toHaveBeenCalled()
      input.remove()

      // 5. 对话框打开时静默豁免
      const dialog = document.createElement('dialog')
      dialog.open = true
      document.body.appendChild(dialog)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', cancelable: true }))
      expect(switchActiveChapterMock).not.toHaveBeenCalled()
      dialog.remove()

      // 6. 菜单浮层打开时静默豁免
      const menu = document.createElement('div')
      menu.setAttribute('role', 'menu')
      document.body.appendChild(menu)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', cancelable: true }))
      expect(switchActiveChapterMock).not.toHaveBeenCalled()
      menu.remove()

      // 7. 长按连发 (repeat: true) 静默豁免，防止路由队列拥堵
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: '[', repeat: true, cancelable: true }),
      )
      expect(switchActiveChapterMock).not.toHaveBeenCalled()

      // 8. 常驻 DOM 但处于关闭态的 [popover][role="dialog"]（如 AppHeader 浮层）不得误拦截快捷键
      const closedPopover = document.createElement('div')
      closedPopover.setAttribute('popover', 'auto')
      closedPopover.setAttribute('role', 'dialog')
      document.body.appendChild(closedPopover)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', cancelable: true }))
      expect(switchActiveChapterMock).toHaveBeenCalledExactlyOnceWith('jm', '123', 'ch3')
      switchActiveChapterMock.mockClear()

      // 9. 当该非 hint Popover 处于原生 :popover-open 展开态时，正确拦截快捷键
      closedPopover.classList.add('is-open')
      const origQuerySelector = document.querySelector.bind(document)
      const querySpy = vi
        .spyOn(document, 'querySelector')
        .mockImplementation((selector: string) => {
          if (selector.includes(':popover-open')) {
            return origQuerySelector(selector.replaceAll(':popover-open', '.is-open'))
          }
          return origQuerySelector(selector)
        })
      try {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', cancelable: true }))
        expect(switchActiveChapterMock).not.toHaveBeenCalled()
      } finally {
        querySpy.mockRestore()
        closedPopover.remove()
      }
    })
    scope.stop()
  })

  it('returns empty chapterRange when activeChapter has zero page_count', () => {
    const info = createPageInfo({
      source: ref('jm'),
      sourceId: ref('123'),
      chapterId: ref('empty-ch'),
      chapters: ref([{ id: 'empty-ch', index: 1, title: '空话', page_count: 0, start: 1 }]),
      detail: ref(mockDetail),
      lastReadPage: ref(0),
    })

    expect(info.chapterRange.value).toBe('')
  })
})
