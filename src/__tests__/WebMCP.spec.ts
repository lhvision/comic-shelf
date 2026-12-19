import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import {
  ref,
  computed,
  reactive,
  shallowRef,
  effectScope,
  nextTick,
  onScopeDispose,
  type Ref,
  type ComputedRef,
} from 'vue'
import { useReaderWebMCP } from '@/composables/useReaderWebMCP'
import { useShelfWebMCP } from '@/composables/useShelfWebMCP'
import { useComicDetailWebMCP } from '@/composables/useComicDetailWebMCP'
import { useDiscoveryWebMCP } from '@/composables/useDiscoveryWebMCP'
import { hasWebMCPSupport, useLazyWebMCP } from '@/composables/useLazyWebMCP'
import { useShelfState } from '@/composables/useShelfState'
import { useLibraryStore, createPlaceholderDetail } from '@/stores/library'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { api } from '@/api/client'
import type { ReaderSettings } from '@/composables/useReaderSettings'
import type { Chapter, ComicDetail } from '@/types'
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'

describe('WebMCP Composables', () => {
  beforeEach(() => {
    setActivePinia(createTestPinia())
  })

  describe('useReaderWebMCP', () => {
    let mockSettings: ReaderSettings
    let currentPage: Ref<number>
    let pageCount: ComputedRef<number>
    let goToPageMock: (page: number) => void
    let prevGroupMock: () => void
    let nextGroupMock: () => void
    let goNextChapterMock: () => void
    let goPrevChapterMock: () => void
    let toggleFavoriteMock: () => void

    beforeEach(() => {
      mockSettings = reactive<ReaderSettings>({
        mode: 'vertical-continuous',
        fit: 'height',
        pagesPerView: 1,
        direction: 'ltr',
        autoTurn: false,
        autoTurnInterval: 10,
        seamless: false,
      })
      currentPage = ref(1)
      pageCount = computed(() => 50)
      goToPageMock = vi.fn<(page: number) => void>((page: number) => {
        currentPage.value = page
      })
      prevGroupMock = vi.fn<() => void>(() => {
        currentPage.value = Math.max(1, currentPage.value - 1)
      })
      nextGroupMock = vi.fn<() => void>(() => {
        currentPage.value = Math.min(50, currentPage.value + 1)
      })
      goNextChapterMock = vi.fn<() => void>()
      goPrevChapterMock = vi.fn<() => void>()
      toggleFavoriteMock = vi.fn<() => void>()
    })

    it('initializes reader WebMCP tools without crashing', () => {
      const scope = effectScope()
      scope.run(() => {
        const mcp = useReaderWebMCP({
          currentPage,
          pageCount,
          settings: mockSettings,
          goToPage: goToPageMock,
          prevGroup: prevGroupMock,
          nextGroup: nextGroupMock,
          goNextChapter: goNextChapterMock,
          goPrevChapter: goPrevChapterMock,
          toggleFavorite: toggleFavoriteMock,
        })
        expect(mcp).toBeDefined()
        expect(mcp!.jumpTool).toBeDefined()
        expect(mcp!.turnTool).toBeDefined()
        expect(mcp!.modeTool).toBeDefined()
        expect(mcp!.fitTool).toBeDefined()
        expect(mcp!.autoTurnTool).toBeDefined()
        expect(mcp!.favTool).toBeDefined()
        expect(mcp!.locateBubbleTool).toBeDefined()
        expect(mcp!.jumpChapterTool).toBeDefined()
      })
      scope.stop()
    })

    it('handles simulated execution for all reader tools', async () => {
      const registeredTools: Record<string, (args: unknown) => Promise<unknown>> = {}
      const registeredSchemas: Record<string, Record<string, unknown>> = {}
      const registerToolMock = vi.fn<
        (toolDef: {
          name: string
          inputSchema?: Record<string, unknown>
          execute: (args: unknown) => Promise<unknown>
        }) => void
      >((toolDef) => {
        registeredTools[toolDef.name] = toolDef.execute
        if (toolDef.inputSchema) {
          registeredSchemas[toolDef.name] = toolDef.inputSchema
        }
      })

      // @ts-expect-error mock window.document
      const originalModelContext = window.document.modelContext
      // @ts-expect-error mock window.document
      window.document.modelContext = {
        registerTool: registerToolMock,
      }

      const routerReplaceMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
      const mockRouter = {
        replace: routerReplaceMock,
      } as unknown as Router
      const mockRoute = {
        query: {},
      } as unknown as RouteLocationNormalizedLoaded

      try {
        const scope = effectScope()
        scope.run(() => {
          useReaderWebMCP({
            currentPage,
            pageCount,
            settings: mockSettings,
            goToPage: goToPageMock,
            prevGroup: prevGroupMock,
            nextGroup: nextGroupMock,
            goNextChapter: goNextChapterMock,
            goPrevChapter: goPrevChapterMock,
            toggleFavorite: toggleFavoriteMock,
            router: mockRouter,
            route: mockRoute,
          })
        })

        await nextTick()

        expect(registerToolMock).toHaveBeenCalled()
        const jumpExecute = registeredTools['reader_jump_to_page']
        expect(jumpExecute).toBeDefined()

        const res = await jumpExecute!({ page: 25 })
        expect(goToPageMock).toHaveBeenCalledWith(25)
        expect(res).toEqual(
          expect.objectContaining({
            content: expect.arrayContaining([
              expect.objectContaining({
                text: expect.stringContaining('25'),
              }),
            ]),
          }),
        )

        // Turn next & prev with step count
        const turnExecute = registeredTools['reader_turn_page']
        expect(turnExecute).toBeDefined()
        await turnExecute!({ direction: 'next', count: 3 })
        expect(nextGroupMock).toHaveBeenCalledTimes(3)
        await turnExecute!({ direction: 'prev', count: 2 })
        expect(prevGroupMock).toHaveBeenCalledTimes(2)

        // Switch mode, fit & seamless
        const modeExecute = registeredTools['reader_switch_mode']
        expect(modeExecute).toBeDefined()
        await modeExecute!({ mode: 'horizontal', seamless: true })
        expect(mockSettings.mode).toBe('horizontal')
        expect(mockSettings.seamless).toBe(true)

        const fitExecute = registeredTools['reader_switch_fit']
        expect(fitExecute).toBeDefined()
        await fitExecute!({ fit: 'width' })
        expect(mockSettings.fit).toBe('width')

        // Auto turn
        const autoTurnExecute = registeredTools['reader_toggle_auto_turn']
        expect(autoTurnExecute).toBeDefined()
        await autoTurnExecute!({ enable: true, interval: 15 })
        expect(mockSettings.autoTurn).toBe(true)
        expect(mockSettings.autoTurnInterval).toBe(15)
        await autoTurnExecute!({ enable: true, interval: 999 })
        expect(mockSettings.autoTurnInterval).toBe(300)
        await autoTurnExecute!({ enable: true, interval: Number.POSITIVE_INFINITY })
        expect(mockSettings.autoTurnInterval).toBe(300)

        // Locate bubble
        const locateExecute = registeredTools['reader_locate_bubble']
        expect(locateExecute).toBeDefined()
        await locateExecute!({
          page: 12,
          box: [0.1, 0.2, 0.3, 0.4],
          text: 'Hello World',
        })
        expect(goToPageMock).toHaveBeenCalledWith(12)
        expect(routerReplaceMock).toHaveBeenCalledWith({
          query: expect.objectContaining({
            page: '12',
            bubble_box: '0.1000,0.2000,0.3000,0.4000',
            bubble_text: 'Hello World',
            highlight_bubble: '1',
          }),
        })

        // 上一次直达的气泡参数（含旧别名 text/bubble）还没熄灭就换页定位：旧页的框与台词不许叠到新页上
        mockRoute.query = {
          page: '3',
          bubble_box: '0.5,0.5,0.6,0.6',
          bubble_boxes: '0.7,0.7,0.8,0.8',
          bubble_text: '旧台词',
          text: '旧别名台词',
          bubble: '1',
          highlight_bubble: '1',
        }
        await locateExecute!({ page: 20, box: [0.1, 0.2, 0.3, 0.4] })
        expect(routerReplaceMock).toHaveBeenLastCalledWith({
          query: { page: '20', bubble_box: '0.1000,0.2000,0.3000,0.4000', highlight_bubble: '1' },
        })

        // 没给坐标只翻页：不能写高亮开关让阅读器画出默认假框，也不挂台词
        await locateExecute!({ page: 21, text: '无框台词' })
        expect(routerReplaceMock).toHaveBeenLastCalledWith({ query: { page: '21' } })

        // Jump chapter
        const chapterExecute = registeredTools['reader_jump_chapter']
        expect(chapterExecute).toBeDefined()
        await chapterExecute!({ direction: 'next' })
        expect(goNextChapterMock).toHaveBeenCalled()
        await chapterExecute!({ direction: 'prev' })
        expect(goPrevChapterMock).toHaveBeenCalled()

        // Favorite
        const favExecute = registeredTools['reader_toggle_favorite']
        expect(favExecute).toBeDefined()
        await favExecute!({ favorite: true })
        expect(toggleFavoriteMock).toHaveBeenCalled()

        scope.stop()
      } finally {
        // @ts-expect-error restore
        window.document.modelContext = originalModelContext
      }
    })
  })

  describe('useShelfWebMCP', () => {
    it('handles shelf search, dialogue FTS5, random pick, import, and opening comics', async () => {
      const registeredTools: Record<string, (args: unknown) => Promise<unknown>> = {}
      const registeredSchemas: Record<string, Record<string, unknown>> = {}
      const registerToolMock = vi.fn<
        (toolDef: {
          name: string
          inputSchema?: Record<string, unknown>
          execute: (args: unknown) => Promise<unknown>
        }) => void
      >((toolDef) => {
        registeredTools[toolDef.name] = toolDef.execute
        if (toolDef.inputSchema) {
          registeredSchemas[toolDef.name] = toolDef.inputSchema
        }
      })

      // @ts-expect-error mock window.document
      const originalModelContext = window.document.modelContext
      // @ts-expect-error mock window.document
      window.document.modelContext = {
        registerTool: registerToolMock,
      }

      const routerPushMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
      const mockRouter = {
        push: routerPushMock,
      } as unknown as Router

      vi.spyOn(api, 'searchDialogue').mockResolvedValue({
        total: 1,
        results: [
          {
            source: 'jm',
            source_id: '123456',
            title: 'Sample Comic',
            page_index: 5,
            text: 'Found dialogue',
            box: [0.1, 0.2, 0.3, 0.4],
            bubble_count: 3,
            other_boxes: [[0.5, 0.6, 0.7, 0.8]],
            rank_score: 0.87,
          },
        ],
      })

      try {
        setActivePinia(createTestPinia())
        const scope = effectScope()
        scope.run(() => {
          const store = useLibraryStore()
          store.items = [
            {
              source: 'jm',
              source_id: '123456',
              display_id: '123456',
              title: 'Sample Comic',
              page_count: 30,
              authors: ['Author A'],
              works: [],
              actors: [],
              tags: ['Romance'],
              favorite: false,
              views: '100',
              likes: '50',
              uploaded_at: '',
              published_at: '',
              updated_at: '',
              imported_at: '',
              cover_paths: [],
              cached_pages: 30,
              cover_count: 1,
              chapter_titles: [],
              last_page: 0,
            },
          ]

          useShelfWebMCP({
            router: mockRouter,
          })
        })

        await nextTick()

        const filterExecute = registeredTools['shelf_search_comics']
        const dialogueExecute = registeredTools['shelf_search_dialogue']
        const randomExecute = registeredTools['shelf_pick_random']
        const openComicExecute = registeredTools['shelf_open_comic']

        expect(filterExecute).toBeDefined()
        expect(dialogueExecute).toBeDefined()
        expect(randomExecute).toBeDefined()
        expect(openComicExecute).toBeDefined()

        // 1. Test filtering with reset & multiple tags
        await filterExecute!({
          reset: true,
          keyword: 'test query',
          tags: ['Romance', 'Fantasy'],
          sortBy: 'pages',
          favoritesOnly: true,
          readingStatus: 'reading',
        })

        const shelfState = useShelfState()
        expect(shelfState.search.value).toBe('test query')
        expect(shelfState.activeTags.value).toEqual(['Romance', 'Fantasy'])
        expect(shelfState.sortBy.value).toBe('pages')
        expect(shelfState.favoritesOnly.value).toBe(true)
        expect(shelfState.readingStatus.value).toBe('reading')

        await filterExecute!({
          tags: ['t1', 't2', 't3', 't4', 't5', 't6'],
        })
        expect(shelfState.activeTags.value).toEqual(['t1', 't2', 't3', 't4', 't5'])

        // 2. Test dialogue search
        const dialogueRes = await dialogueExecute!({ query: 'Found dialogue' })
        expect(api.searchDialogue).toHaveBeenCalledWith('Found dialogue', undefined, 10)
        expect(dialogueRes).toEqual(
          expect.objectContaining({
            content: expect.arrayContaining([
              expect.objectContaining({
                text: expect.stringContaining('Found dialogue'),
              }),
            ]),
          }),
        )
        // 页级字段原样透传给 agent，不替后端补默认值
        const toPayload = (res: unknown) =>
          JSON.parse((res as { content: Array<{ text: string }> }).content[0]!.text)
        expect(toPayload(dialogueRes).matches[0]).toEqual(
          expect.objectContaining({
            bubble_count: 3,
            other_boxes: [[0.5, 0.6, 0.7, 0.8]],
            rank_score: 0.87,
          }),
        )
        vi.mocked(api.searchDialogue).mockResolvedValueOnce({
          total: 1,
          results: [
            {
              source: 'jm',
              source_id: '123456',
              title: 'Sample Comic',
              page_index: 6,
              text: 'No count',
              box: [],
              other_boxes: [],
              rank_score: 1,
            },
          ],
        })
        const noCountRes = await dialogueExecute!({ query: 'No count' })
        expect(toPayload(noCountRes).matches[0]).not.toHaveProperty('bubble_count')

        // 3. Test pick random and enter reader
        await randomExecute!({ openReader: true })
        expect(routerPushMock).toHaveBeenCalledWith({
          name: 'reader',
          params: { source: 'jm', sourceId: '123456', page: 1 },
        })

        // 4. Test open comic with chapter
        await openComicExecute!({ source: 'jm', source_id: '123456', chapter_id: 'c2' })
        expect(routerPushMock).toHaveBeenCalledWith({
          name: 'comic-chapter',
          params: { source: 'jm', sourceId: '123456', chapterId: 'c2' },
        })

        // 5. Test read comic directly with bubble
        const readComicExecute = registeredTools['shelf_read_comic']
        expect(readComicExecute).toBeDefined()
        await readComicExecute!({
          source: 'jm',
          source_id: '123456',
          page: 5,
          bubble_box: [0.1, 0.2, 0.3, 0.4],
          other_boxes: [[0.5, 0.6, 0.7, 0.8]],
          bubble_text: 'Found dialogue',
        })
        expect(routerPushMock).toHaveBeenCalledWith({
          name: 'reader',
          params: { source: 'jm', sourceId: '123456', page: 5 },
          query: {
            page: '5',
            bubble_box: '0.1000,0.2000,0.3000,0.4000',
            bubble_boxes: '0.5000,0.6000,0.7000,0.8000',
            bubble_text: 'Found dialogue',
            highlight_bubble: '1',
          },
        })

        // 6. Test image search
        const imageSearchSpy = vi.spyOn(api, 'imageSearch')
        imageSearchSpy.mockClear()
        imageSearchSpy.mockResolvedValue([
          {
            source: 'jm',
            source_id: '123456',
            page_index: 8,
            is_cover: false,
            score: 0.945,
          },
        ])
        const imageSearchExecute = registeredTools['shelf_search_image']
        expect(imageSearchExecute).toBeDefined()
        const imgRes = await imageSearchExecute!({
          image_base64: 'data:image/jpeg;base64,aGVsbG8=',
        })
        expect(api.imageSearch).toHaveBeenCalled()
        const firstUploadedFile = vi.mocked(api.imageSearch).mock.calls[0]?.[0]
        expect(firstUploadedFile).toBeInstanceOf(File)
        expect(firstUploadedFile?.type).toBe('image/jpeg')
        expect(firstUploadedFile?.size).toBe(5)

        await imageSearchExecute!({
          image_base64: 'aGVsbG8=',
        })
        const rawUploadedFile = vi.mocked(api.imageSearch).mock.calls[1]?.[0]
        expect(rawUploadedFile).toBeInstanceOf(File)
        expect(rawUploadedFile?.type).toBe('image/jpeg')
        expect(rawUploadedFile?.size).toBe(5)

        await imageSearchExecute!({
          image_base64: 'data:image/png;charset=utf-8;base64,aGVsbG8=',
        })
        const pngUploadedFile = vi.mocked(api.imageSearch).mock.calls[2]?.[0]
        expect(pngUploadedFile).toBeInstanceOf(File)
        expect(pngUploadedFile?.type).toBe('image/png')
        expect(pngUploadedFile?.size).toBe(5)

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
          blob: async () => new Blob(['hello'], { type: 'image/png;charset=utf-8' }),
        } as Response)
        const plainRes = (await imageSearchExecute!({
          image_base64: 'data:image/png,hello',
        })) as { isError?: boolean }
        expect(plainRes.isError).toBeUndefined()
        const plainDataUriFile = vi.mocked(api.imageSearch).mock.calls[3]?.[0]
        expect(plainDataUriFile).toBeInstanceOf(File)
        expect(plainDataUriFile?.type).toBe('image/png')
        expect(plainDataUriFile?.size).toBe(5)
        expect(fetchSpy).toHaveBeenCalledTimes(1)

        fetchSpy.mockClear()
        const invalidImageInputs: Array<[string, string]> = [
          ['data:image/svg+xml;base64,PHN2Zy8+', '不支持的图像 MIME 类型: image/svg+xml'],
          [
            'data:image/svg+xml;charset=utf-8,%3Csvg%20onload%3Dalert(1)%2F%3E',
            '不支持的图像 MIME 类型: image/svg+xml',
          ],
          ['data:image/svg,foo', '不支持的图像 MIME 类型: image/svg'],
          ['data:,%3Cscript%3E', '不支持的图像 MIME 类型: text/plain'],
          ['data:;charset=utf-8,hello', '不支持的图像 MIME 类型: text/plain'],
          ['data:;base64,aGVsbG8=', '不支持的图像 MIME 类型: text/plain'],
          ['data:text/html,%3Cscript%3E', '不支持的图像 MIME 类型: text/html'],
          ['data:image/jpeg;base64', '无效的 data: URI'],
          ['data:image/jpeg;base64,', '图片 Base64 数据为空'],
          ['not@base64!', '图片 Base64 编码格式无效'],
          ['AAAA'.repeat(5_250_000), '图片体积超过 15MB 限制'],
        ]
        for (const [payload, expectedMsg] of invalidImageInputs) {
          const errRes = (await imageSearchExecute!({ image_base64: payload })) as {
            content: Array<{ text: string }>
            isError?: boolean
          }
          expect(errRes.isError).toBe(true)
          expect(errRes.content[0]?.text).toContain(expectedMsg)
        }
        expect(fetchSpy).not.toHaveBeenCalled()
        expect(api.imageSearch).toHaveBeenCalledTimes(4)
        fetchSpy.mockRestore()
        expect(imgRes).toEqual(
          expect.objectContaining({
            content: expect.arrayContaining([
              expect.objectContaining({
                text: expect.stringContaining('95%'),
              }),
            ]),
          }),
        )

        // 7. Test import comic with auto inference, tags, favorite & open_after
        vi.spyOn(api, 'importComic').mockResolvedValue({
          from_cache: false,
          background: true,
          prefetched: 0,
          warnings: [],
          meta: createPlaceholderDetail({
            source: 'jm',
            source_id: '999999',
            display_id: '999999',
            title: 'Imported Title',
            page_count: 20,
            authors: [],
            works: [],
            actors: [],
            tags: [],
            favorite: false,
            views: '0',
            likes: '0',
            uploaded_at: '',
            published_at: '',
            updated_at: '',
            imported_at: '',
            cover_paths: [],
            cached_pages: 0,
            cover_count: 1,
            chapter_titles: [],
            last_page: 0,
          }).meta,
        })
        const mockImportDetail = createPlaceholderDetail({
          source: 'jm',
          source_id: '999999',
          display_id: '999999',
          title: 'Imported Title',
          page_count: 20,
          authors: [],
          works: [],
          actors: [],
          tags: ['ExistingTag'],
          favorite: false,
          views: '0',
          likes: '0',
          uploaded_at: '',
          published_at: '',
          updated_at: '',
          imported_at: '',
          cover_paths: [],
          cached_pages: 0,
          cover_count: 1,
          chapter_titles: [],
          last_page: 0,
        })
        const setFavSpy = vi
          .spyOn(api, 'setFavorite')
          .mockResolvedValue({ ok: true, favorite: true })
        const updateMetaSpy = vi.spyOn(api, 'updateMetadata').mockResolvedValue(mockImportDetail)
        vi.spyOn(api, 'detail').mockResolvedValue(mockImportDetail)

        const importLocalSpy = vi.spyOn(api, 'importLocalPath')
        const importComicExecute = registeredTools['shelf_import_comic']
        expect(importComicExecute).toBeDefined()

        // Schema must NOT expose source="local" or local_path
        const importProps = (registeredSchemas['shelf_import_comic']?.properties ?? {}) as Record<
          string,
          { enum?: string[] }
        >
        expect(importProps.source?.enum).toEqual(['jm', 'picacg', 'copymanga'])
        expect(importProps).not.toHaveProperty('local_path')

        // 缺少 source 时必须阻断并返回友好中文错误提示
        const missingSourceRes = (await importComicExecute!({ id: '999999' })) as {
          content: Array<{ text: string }>
          isError?: boolean
        }
        expect(missingSourceRes.isError).toBe(true)
        expect(missingSourceRes.content[0]?.text).toContain(
          '收录漫画必须显式指定远端来源 Provider (source: "jm" | "picacg" | "copymanga")',
        )

        // 传入非法 source 时必须阻断
        const invalidSourceRes = (await importComicExecute!({
          id: '999999',
          source: 'unsupported',
        })) as {
          content: Array<{ text: string }>
          isError?: boolean
        }
        expect(invalidSourceRes.isError).toBe(true)
        expect(invalidSourceRes.content[0]?.text).toContain(
          '收录漫画必须显式指定远端来源 Provider (source: "jm" | "picacg" | "copymanga")',
        )

        // 传入 source="local" 或 local_path 时必须严格阻断，严禁调用 api.importLocalPath
        const localSourceRes = (await importComicExecute!({
          id: '/etc/passwd',
          source: 'local',
        })) as {
          content: Array<{ text: string }>
          isError?: boolean
        }
        expect(localSourceRes.isError).toBe(true)
        expect(localSourceRes.content[0]?.text).toContain('WebMCP 已禁用服务器本地路径导入')

        const localPathRes = (await importComicExecute!({
          id: '523607',
          local_path: 'public/frames',
          source: 'jm',
        })) as {
          content: Array<{ text: string }>
          isError?: boolean
        }
        expect(localPathRes.isError).toBe(true)
        expect(localPathRes.content[0]?.text).toContain('WebMCP 已禁用服务器本地路径导入')
        expect(importLocalSpy).not.toHaveBeenCalled()

        const importRes = await importComicExecute!({
          id: '999999',
          source: 'jm',
          prefetch_all: true,
          favorite: true,
          tags: ['NewTag'],
          open_after: true,
        })
        expect(api.importComic).toHaveBeenCalledWith({
          id: '999999',
          source: 'jm',
          prefetch_covers: 4,
          prefetch_all: true,
        })
        expect(setFavSpy).toHaveBeenCalledWith('jm', '999999', true)
        expect(updateMetaSpy).toHaveBeenCalledWith('jm', '999999', {
          tags: ['ExistingTag', 'NewTag'],
        })
        expect(routerPushMock).toHaveBeenCalledWith({
          name: 'comic-detail',
          params: { source: 'jm', sourceId: '999999' },
        })
        expect(importRes).toEqual(
          expect.objectContaining({
            content: expect.arrayContaining([
              expect.objectContaining({
                text: expect.stringContaining('Imported Title'),
              }),
            ]),
          }),
        )

        // 已在书库中：不改红心与标签，返回值必须如实说明，不能照抄请求里的 favorite
        vi.mocked(api.importComic).mockResolvedValueOnce({
          from_cache: true,
          prefetched: 0,
          warnings: [],
          meta: mockImportDetail.meta,
        })
        setFavSpy.mockClear()
        const cachedRes = (await importComicExecute!({
          id: '999999',
          source: 'jm',
          favorite: true,
        })) as {
          content: Array<{ text: string }>
        }
        expect(setFavSpy).not.toHaveBeenCalled()
        const cachedComic = JSON.parse(cachedRes.content[0]?.text ?? '{}').comic
        expect(cachedComic.favorite).toBe(false)
        expect(cachedComic.warnings).toEqual(['已在书库中，未改动已有的红心与标签'])

        scope.stop()
      } finally {
        // @ts-expect-error restore
        window.document.modelContext = originalModelContext
      }
    })

    it('handles batch comic import with error isolation, deduplication and skipped cache items', async () => {
      const registeredTools: Record<string, (args: unknown) => Promise<unknown>> = {}
      const registeredSchemas: Record<string, Record<string, unknown>> = {}
      const registerToolMock = vi.fn<
        (toolDef: {
          name: string
          inputSchema?: Record<string, unknown>
          execute: (args: unknown) => Promise<unknown>
        }) => void
      >((toolDef) => {
        registeredTools[toolDef.name] = toolDef.execute
        if (toolDef.inputSchema) {
          registeredSchemas[toolDef.name] = toolDef.inputSchema
        }
      })

      // @ts-expect-error mock window.document
      const originalModelContext = window.document.modelContext
      // @ts-expect-error mock window.document
      window.document.modelContext = {
        registerTool: registerToolMock,
      }

      const routerPushMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
      const mockRouter = {
        push: routerPushMock,
      } as unknown as Router

      const importComicMock = vi
        .fn<typeof api.importComic>()
        .mockResolvedValueOnce({
          meta: createPlaceholderDetail({
            source: 'jm',
            source_id: '111111',
            display_id: '111111',
            title: 'Comic One',
            page_count: 50,
            authors: [],
            works: [],
            actors: [],
            tags: [],
            favorite: false,
            views: '0',
            likes: '0',
            uploaded_at: '',
            published_at: '',
            updated_at: '',
            imported_at: '',
            cover_paths: [],
            cached_pages: 0,
            cover_count: 1,
            chapter_titles: [],
            last_page: 0,
          }).meta,
          from_cache: false,
          prefetched: 0,
          warnings: [],
        })
        .mockResolvedValueOnce({
          meta: createPlaceholderDetail({
            source: 'jm',
            source_id: '222222',
            display_id: '222222',
            title: 'Comic Two',
            page_count: 40,
            authors: [],
            works: [],
            actors: [],
            tags: [],
            favorite: false,
            views: '0',
            likes: '0',
            uploaded_at: '',
            published_at: '',
            updated_at: '',
            imported_at: '',
            cover_paths: [],
            cached_pages: 0,
            cover_count: 1,
            chapter_titles: [],
            last_page: 0,
          }).meta,
          from_cache: true,
          prefetched: 0,
          warnings: [],
        })
        .mockRejectedValueOnce(new Error('404 Not Found'))

      vi.spyOn(api, 'importComic').mockImplementation(importComicMock)
      const setFavSpy = vi.spyOn(api, 'setFavorite').mockResolvedValue({ ok: true, favorite: true })

      try {
        const scope = effectScope()
        scope.run(() => {
          useShelfWebMCP({ router: mockRouter, throttleDelayMs: 0 })
        })

        expect(registeredTools['shelf_batch_import_comics']).toBeDefined()

        // 验证缺失 source 时的阻断拦截与友好提示
        const missingSourceBatchRes = (await registeredTools['shelf_batch_import_comics']!({
          items: 'JM111111',
        })) as {
          content: Array<{ text: string }>
          isError?: boolean
        }
        expect(missingSourceBatchRes.isError).toBe(true)
        expect(missingSourceBatchRes.content[0]?.text).toContain(
          '收录漫画必须显式指定远端来源 Provider (source: "jm" | "picacg" | "copymanga")',
        )

        // 验证传入非法 source 及 source="local" 时的快速阻断
        const invalidSourceBatchRes = (await registeredTools['shelf_batch_import_comics']!({
          source: 'unknown',
          items: 'JM111111',
        })) as {
          content: Array<{ text: string }>
          isError?: boolean
        }
        expect(invalidSourceBatchRes.isError).toBe(true)
        expect(invalidSourceBatchRes.content[0]?.text).toContain(
          '收录漫画必须显式指定远端来源 Provider (source: "jm" | "picacg" | "copymanga")',
        )

        const localSourceBatchRes = (await registeredTools['shelf_batch_import_comics']!({
          source: 'local',
          items: '/srv/comics/book1',
        })) as {
          content: Array<{ text: string }>
          isError?: boolean
        }
        expect(localSourceBatchRes.isError).toBe(true)
        expect(localSourceBatchRes.content[0]?.text).toContain('WebMCP 已禁用服务器本地路径导入')

        const batchRes = (await registeredTools['shelf_batch_import_comics']!({
          source: 'jm',
          items: 'JM111111, JM222222, JM333333',
          favorite: true,
        })) as {
          content: Array<{ text: string }>
        }

        const firstContent = batchRes.content[0]
        expect(firstContent).toBeDefined()
        const parsed = JSON.parse(firstContent?.text ?? '{}')
        expect(parsed.total).toBe(3)
        expect(parsed.succeeded).toBe(1)
        expect(parsed.skipped).toBe(1)
        expect(parsed.failed).toBe(1)
        expect(parsed.results[0].status).toBe('success')
        expect(parsed.results[1].status).toBe('skipped')
        expect(parsed.results[2].status).toBe('failed')
        expect(parsed.results[2].error).toContain('404')
        // 跳过的条目不加红心，并在明细与汇总里都说明
        expect(setFavSpy).toHaveBeenCalledTimes(1)
        expect(setFavSpy).toHaveBeenCalledWith('jm', '111111', true)
        expect(parsed.results[1].warnings).toEqual(['已在书库中，未改动已有的红心与标签'])
        expect(parsed.message).toContain('其中 1 本有警告')

        // 验证对多行、逗号分隔及 Markdown 序号/列表前缀纯文本输入的兼容与清洗
        const textBatchRes = (await registeredTools['shelf_batch_import_comics']!({
          source: 'jm',
          items: '1. JM111111\n2. JM222222, - JM333333',
        })) as {
          content: Array<{ text: string }>
        }
        const textParsed = JSON.parse(textBatchRes.content[0]?.text ?? '{}')
        expect(textParsed.total).toBe(3)
        expect(textParsed.results[0].id).toBe('JM111111')
        expect(textParsed.results[1].id).toBe('JM222222')
        expect(textParsed.results[2].id).toBe('JM333333')

        // 验证并发调用互斥锁（Fail-Fast）拦截
        const pendingFirst = registeredTools['shelf_batch_import_comics']!({
          source: 'jm',
          items: 'JM111111',
        })
        const conflictRes = (await registeredTools['shelf_batch_import_comics']!({
          source: 'jm',
          items: 'JM222222',
        })) as {
          content: Array<{ text: string }>
          isError?: boolean
        }
        expect(conflictRes.isError).toBe(true)
        expect(conflictRes.content[0]?.text).toContain('当前已有批量收录任务正在执行中')
        await pendingFirst

        scope.stop()
      } finally {
        // @ts-expect-error restore
        window.document.modelContext = originalModelContext
      }
    })
  })

  describe('useComicDetailWebMCP', () => {
    it('handles reading start, caching, chapter switching, metadata update and inspection', async () => {
      const registeredTools: Record<string, (args: unknown) => Promise<unknown>> = {}
      const registeredSchemas: Record<string, Record<string, unknown>> = {}
      const registerToolMock = vi.fn<
        (toolDef: {
          name: string
          inputSchema?: Record<string, unknown>
          execute: (args: unknown) => Promise<unknown>
        }) => void
      >((toolDef) => {
        registeredTools[toolDef.name] = toolDef.execute
        if (toolDef.inputSchema) {
          registeredSchemas[toolDef.name] = toolDef.inputSchema
        }
      })

      // @ts-expect-error mock window.document
      const originalModelContext = window.document.modelContext
      // @ts-expect-error mock window.document
      window.document.modelContext = {
        registerTool: registerToolMock,
      }

      const routerPushMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
      const mockRouter = {
        push: routerPushMock,
      } as unknown as Router

      const mockDetail = createPlaceholderDetail({
        source: 'jm',
        source_id: '523607',
        display_id: '523607',
        title: 'Test Comic Title',
        authors: ['Test Artist'],
        works: [],
        actors: [],
        tags: ['Action', 'Fantasy'],
        favorite: true,
        page_count: 100,
        views: '1000',
        likes: '500',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '',
        cover_paths: [],
        cached_pages: 80,
        cover_count: 1,
        chapter_titles: ['Chapter 1', 'Chapter 2'],
        last_page: 0,
      })
      mockDetail.meta.chapters = [
        { id: 'c1', title: 'Chapter 1', page_count: 50, start: 1, index: 1 },
        { id: 'c2', title: 'Chapter 2', page_count: 50, start: 51, index: 2 },
      ]

      const detailRef = shallowRef<ComicDetail | null>(mockDetail)
      const chaptersRef = computed<Chapter[]>(() => mockDetail.meta.chapters || [])
      const lastReadRef = ref(15)
      const cacheAllMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
      const cacheChapterMock = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined)
      const toggleFavMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)

      vi.spyOn(api, 'createDirectPass').mockResolvedValue({
        token: 'mock-temp-token-xyz',
        source: 'jm',
        source_id: '523607',
        page_index: 15,
        expires_at: 1700007200,
        expires_in: 7200,
        direct_url: '/comic/jm/523607/read/15?temp_token=mock-temp-token-xyz',
      })

      try {
        const scope = effectScope()
        scope.run(() => {
          useComicDetailWebMCP({
            source: computed(() => 'jm'),
            sourceId: computed(() => '523607'),
            detail: detailRef,
            chapters: chaptersRef,
            lastRead: lastReadRef,
            router: mockRouter,
            cacheAll: cacheAllMock,
            cacheChapter: cacheChapterMock,
            toggleFavorite: toggleFavMock,
            activeChapterId: computed(() => 'c1'),
          })
        })

        await nextTick()

        const startReading = registeredTools['detail_start_reading']
        const cacheAll = registeredTools['detail_cache_all_pages']
        const cacheChapter = registeredTools['detail_cache_chapter']
        const openChapter = registeredTools['detail_open_chapter']
        const getInfo = registeredTools['detail_get_comic_info']
        const toggleFav = registeredTools['detail_toggle_favorite']
        const createDirectPass = registeredTools['detail_create_direct_pass']

        expect(startReading).toBeDefined()
        expect(cacheAll).toBeDefined()
        expect(cacheChapter).toBeDefined()
        expect(openChapter).toBeDefined()
        expect(getInfo).toBeDefined()
        expect(toggleFav).toBeDefined()
        expect(createDirectPass).toBeDefined()

        // 1. Start reading from last read
        await startReading!({})
        expect(routerPushMock).toHaveBeenCalledWith({
          name: 'reader',
          params: { source: 'jm', sourceId: '523607', page: 15 },
          query: { page: '15', chapter: 'c1' },
        })

        // 2. Start reading from chapter_id c2
        await startReading!({ chapter_id: 'c2' })
        expect(routerPushMock).toHaveBeenCalledWith({
          name: 'reader',
          params: { source: 'jm', sourceId: '523607', page: 51 },
          query: { page: '51', chapter: 'c2' },
        })

        // 3. Cache all
        await cacheAll!({})
        expect(cacheAllMock).toHaveBeenCalled()

        // 4. Cache chapter
        await cacheChapter!({ chapter_id: 'c2' })
        expect(cacheChapterMock).toHaveBeenCalledWith('c2')

        // 5. Open chapter
        await openChapter!({ chapter_id: 'c2' })
        expect(routerPushMock).toHaveBeenCalledWith({
          name: 'comic-chapter',
          params: { source: 'jm', sourceId: '523607', chapterId: 'c2' },
        })

        // 6. Get comic info
        const infoRes = await getInfo!({})
        expect(infoRes).toEqual(
          expect.objectContaining({
            content: expect.arrayContaining([
              expect.objectContaining({
                text: expect.stringContaining('Test Comic Title'),
              }),
            ]),
          }),
        )

        // 7. Toggle favorite
        await toggleFav!({ favorite: false })
        expect(toggleFavMock).toHaveBeenCalled()

        // 8. Create direct pass
        const directPassRes = await createDirectPass!({ page: 15, ttl_seconds: 3600 })
        expect(api.createDirectPass).toHaveBeenCalledWith({
          source: 'jm',
          source_id: '523607',
          page_index: 15,
          ttl_seconds: 3600,
        })
        expect(directPassRes).toEqual(
          expect.objectContaining({
            content: expect.arrayContaining([
              expect.objectContaining({
                text: expect.stringContaining('mock-temp-token-xyz'),
              }),
            ]),
          }),
        )

        // 9. Globally hidden work (hidden_from_guest: true) must reject direct pass creation
        vi.mocked(api.createDirectPass).mockClear()
        mockDetail.meta.hidden_from_guest = true
        const hiddenDirectPassRes = (await createDirectPass!({ page: 1 })) as {
          content: Array<{ text: string }>
          isError?: boolean
        }
        expect(hiddenDirectPassRes.isError).toBe(true)
        expect(hiddenDirectPassRes.content[0]?.text).toContain('全局隐藏作品禁止签发单本直达链接')
        expect(api.createDirectPass).not.toHaveBeenCalled()

        scope.stop()
      } finally {
        // @ts-expect-error restore
        window.document.modelContext = originalModelContext
      }
    })
  })

  describe('useDiscoveryWebMCP', () => {
    it('handles ranking queries, timeframe switching, ingestion and navigation', async () => {
      const registeredTools: Record<string, (args: unknown) => Promise<unknown>> = {}
      const registeredSchemas: Record<string, Record<string, unknown>> = {}
      const registerToolMock = vi.fn<
        (toolDef: {
          name: string
          inputSchema?: Record<string, unknown>
          execute: (args: unknown) => Promise<unknown>
        }) => void
      >((toolDef) => {
        registeredTools[toolDef.name] = toolDef.execute
        if (toolDef.inputSchema) {
          registeredSchemas[toolDef.name] = toolDef.inputSchema
        }
      })

      // @ts-expect-error mock window.document
      const originalModelContext = window.document.modelContext
      // @ts-expect-error mock window.document
      window.document.modelContext = {
        registerTool: registerToolMock,
      }

      const routerPushMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
      const mockRouter = {
        push: routerPushMock,
      } as unknown as Router

      const timeframeRef = ref<'week' | 'month' | 'day'>('week')
      const mockFeed = {
        timeframe: 'week' as const,
        updated_at: '',
        items: [
          {
            id: '888888',
            source: 'jm' as const,
            source_id: '888888',
            title: 'Top Discovery Comic',
            author: 'Great Artist',
            category: 'Comedy',
            in_library: false,
          },
        ],
      }
      const feedRef = shallowRef(mockFeed)
      const loadRankingMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
      const ingestComicMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)

      try {
        const { useDiscoveryWebMCP } = await import('@/composables/useDiscoveryWebMCP')
        const scope = effectScope()
        scope.run(() => {
          useDiscoveryWebMCP({
            timeframe: timeframeRef,
            feed: feedRef,
            loadRanking: loadRankingMock,
            ingestComic: ingestComicMock,
            router: mockRouter,
          })
        })

        await nextTick()

        const getRanking = registeredTools['discovery_get_ranking']
        const switchTimeframe = registeredTools['discovery_switch_timeframe']
        const ingestComic = registeredTools['discovery_ingest_comic']
        const openDetail = registeredTools['discovery_open_detail']

        expect(getRanking).toBeDefined()
        expect(switchTimeframe).toBeDefined()
        expect(ingestComic).toBeDefined()
        expect(openDetail).toBeDefined()

        // 1. Get ranking with limit and category filter
        const res = await getRanking!({
          timeframe: 'month',
          refresh: true,
          limit: 5,
          category: 'Comedy',
        })
        expect(loadRankingMock).toHaveBeenCalledWith('jm', 'month', true)
        expect(res).toEqual(
          expect.objectContaining({
            content: expect.arrayContaining([
              expect.objectContaining({
                text: expect.stringContaining('Top Discovery Comic'),
              }),
            ]),
          }),
        )

        // 2. Switch timeframe
        await switchTimeframe!({ timeframe: 'day' })
        expect(loadRankingMock).toHaveBeenCalledWith('jm', 'day', false)

        // 3. Ingest comic and navigate
        await ingestComic!({ source_id: '888888', open_after: true })
        expect(ingestComicMock).toHaveBeenCalled()
        expect(routerPushMock).toHaveBeenCalledWith({
          name: 'comic-detail',
          params: { source: 'jm', sourceId: '888888' },
        })

        // 4. Open detail
        await openDetail!({ source: 'jm', source_id: '888888' })
        expect(routerPushMock).toHaveBeenCalledWith({
          name: 'comic-detail',
          params: { source: 'jm', sourceId: '888888' },
        })

        scope.stop()
      } finally {
        // @ts-expect-error restore
        window.document.modelContext = originalModelContext
      }
    })
  })

  describe('WebMCP Role Isolation (Guest vs Curator Gating)', () => {
    it('does not register curator-only tools on guest sessions while keeping read tools active', async () => {
      const registeredTools: Record<string, (args: unknown) => Promise<unknown>> = {}
      const registeredSchemas: Record<string, Record<string, unknown>> = {}
      const registerToolMock = vi.fn<
        (toolDef: {
          name: string
          inputSchema?: Record<string, unknown>
          execute: (args: unknown) => Promise<unknown>
        }) => void
      >((toolDef) => {
        registeredTools[toolDef.name] = toolDef.execute
        if (toolDef.inputSchema) {
          registeredSchemas[toolDef.name] = toolDef.inputSchema
        }
      })

      // @ts-expect-error mock window.document
      const originalModelContext = window.document.modelContext
      // @ts-expect-error mock window.document
      window.document.modelContext = {
        registerTool: registerToolMock,
      }

      const mockRouter = {
        push: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      } as unknown as Router

      const { useAuth } = await import('@/composables/useAuth')
      const auth = useAuth()
      const prevAuthRequired = auth.authRequired.value
      const prevRole = auth.role.value
      const prevAuth = auth.authenticated.value

      auth.authRequired.value = true
      auth.authenticated.value = true
      auth.role.value = 'guest'
      expect(auth.canWrite.value).toBe(false)

      try {
        const scope = effectScope()
        scope.run(() => {
          // 1. Shelf
          const shelfMcp = useShelfWebMCP({ router: mockRouter })
          expect(shelfMcp.searchComicsTool).toBeDefined()
          expect(shelfMcp.importComicTool).toBeUndefined()

          // 2. Detail
          const mockDetail = createPlaceholderDetail({
            source: 'jm',
            source_id: '123',
            display_id: '123',
            title: 'Guest View Comic',
            page_count: 10,
            authors: [],
            works: [],
            actors: [],
            tags: [],
            favorite: false,
            views: '0',
            likes: '0',
            uploaded_at: '',
            published_at: '',
            updated_at: '',
            imported_at: '',
            cover_paths: [],
            cached_pages: 0,
            cover_count: 1,
            chapter_titles: [],
            last_page: 0,
          })
          const detailMcp = useComicDetailWebMCP({
            source: computed(() => 'jm'),
            sourceId: computed(() => '123'),
            detail: shallowRef(mockDetail),
            chapters: computed(() => []),
            lastRead: ref(1),
            router: mockRouter,
          })
          expect(detailMcp.startReadingTool).toBeDefined()
          expect(detailMcp.cacheAllTool).toBeUndefined()
          expect(detailMcp.cacheChapterTool).toBeUndefined()
          expect(detailMcp.createDirectPassTool).toBeUndefined()

          // 3. Discovery
          const discoveryMcp = useDiscoveryWebMCP({
            timeframe: ref('week'),
            feed: shallowRef(null),
            loadRanking: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
            ingestComic: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
            router: mockRouter,
          })
          expect(discoveryMcp.getRankingTool).toBeDefined()
          expect(discoveryMcp.ingestComicTool).toBeUndefined()
        })

        await nextTick()

        // Tools available for guest
        expect(registeredTools['shelf_search_comics']).toBeDefined()
        expect(registeredTools['shelf_import_comic']).toBeUndefined()
        expect(registeredTools['detail_start_reading']).toBeDefined()
        expect(registeredTools['detail_cache_all_pages']).toBeUndefined()
        expect(registeredTools['detail_create_direct_pass']).toBeUndefined()
        expect(registeredTools['discovery_get_ranking']).toBeDefined()
        expect(registeredTools['discovery_ingest_comic']).toBeUndefined()

        scope.stop()
      } finally {
        auth.authRequired.value = prevAuthRequired
        auth.role.value = prevRole
        auth.authenticated.value = prevAuth
        // @ts-expect-error restore
        window.document.modelContext = originalModelContext
      }
    })

    it('completely shuts down all WebMCP registration for single-book sandbox temporary sessions (Zero MCP Attack Surface)', async () => {
      const registeredTools: Record<string, (args: unknown) => Promise<unknown>> = {}
      const registeredSchemas: Record<string, Record<string, unknown>> = {}
      const registerToolMock = vi.fn<
        (toolDef: {
          name: string
          inputSchema?: Record<string, unknown>
          execute: (args: unknown) => Promise<unknown>
        }) => void
      >((toolDef) => {
        registeredTools[toolDef.name] = toolDef.execute
        if (toolDef.inputSchema) {
          registeredSchemas[toolDef.name] = toolDef.inputSchema
        }
      })

      // @ts-expect-error mock window.document
      const originalModelContext = window.document.modelContext
      // @ts-expect-error mock window.document
      window.document.modelContext = {
        registerTool: registerToolMock,
      }

      const { useAuth } = await import('@/composables/useAuth')
      const auth = useAuth()
      const prevAuthRequired = auth.authRequired.value
      const prevRole = auth.role.value
      const prevAuth = auth.authenticated.value
      const prevUserId = auth.userId.value

      auth.authRequired.value = true
      auth.role.value = 'guest'
      auth.authenticated.value = true
      auth.userId.value = 'direct:jm:523607'

      expect(auth.isDirectPass.value).toBe(true)

      const routerPushMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
      const mockRouter = { push: routerPushMock } as unknown as Router

      try {
        const scope = effectScope()
        scope.run(() => {
          // 1. Shelf
          const shelfMcp = useShelfWebMCP({ router: mockRouter })
          expect(shelfMcp.isSupported.value).toBe(false)
          expect(shelfMcp.searchComicsTool).toBeUndefined()

          // 2. Detail
          const mockDetail = createPlaceholderDetail({
            source: 'jm',
            source_id: '523607',
            display_id: '523607',
            title: 'Direct Pass Comic',
            page_count: 10,
            authors: [],
            works: [],
            actors: [],
            tags: [],
            favorite: false,
            views: '0',
            likes: '0',
            uploaded_at: '',
            published_at: '',
            updated_at: '',
            imported_at: '',
            cover_paths: [],
            cached_pages: 0,
            cover_count: 1,
            chapter_titles: [],
            last_page: 0,
          })
          const detailMcp = useComicDetailWebMCP({
            source: computed(() => 'jm'),
            sourceId: computed(() => '523607'),
            detail: shallowRef(mockDetail),
            chapters: computed(() => []),
            lastRead: ref(1),
            router: mockRouter,
          })
          expect(detailMcp.isSupported.value).toBe(false)
          expect(detailMcp.startReadingTool).toBeUndefined()

          // 3. Reader
          const readerMcp = useReaderWebMCP({
            currentPage: ref(1),
            pageCount: computed(() => 10),
            settings: {
              mode: 'vertical',
              direction: 'ltr',
              fit: 'width',
              pagesPerView: 1,
              seamless: true,
              theme: 'dark',
              autoTurn: false,
              autoTurnInterval: 5,
              brightness: 100,
            } as unknown as ReaderSettings,
            goToPage: vi.fn<(page: number) => void>(),
            prevGroup: vi.fn<() => void>(),
            nextGroup: vi.fn<() => void>(),
          })
          expect(readerMcp.isSupported.value).toBe(false)
          expect(readerMcp.jumpTool).toBeUndefined()

          // 4. Discovery
          const discoveryMcp = useDiscoveryWebMCP({
            timeframe: ref('week'),
            feed: shallowRef(null),
            loadRanking: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
            ingestComic: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
            router: mockRouter,
          })
          expect(discoveryMcp.isSupported.value).toBe(false)
          expect(discoveryMcp.getRankingTool).toBeUndefined()
        })

        await nextTick()

        // Absolutely zero tools registered on document.modelContext!
        expect(registerToolMock).not.toHaveBeenCalled()
        expect(Object.keys(registeredTools).length).toBe(0)

        scope.stop()
      } finally {
        auth.authRequired.value = prevAuthRequired
        auth.role.value = prevRole
        auth.authenticated.value = prevAuth
        auth.userId.value = prevUserId
        // @ts-expect-error restore
        window.document.modelContext = originalModelContext
      }
    })

    it('useLazyWebMCP waits for auth check, stays dormant for direct-pass, and remounts reactively on role/permission change', async () => {
      const { useAuth } = await import('@/composables/useAuth')
      const auth = useAuth()
      const prevAuthRequired = auth.authRequired.value
      const prevRole = auth.role.value
      const prevAuth = auth.authenticated.value
      const prevUserId = auth.userId.value
      const prevChecking = auth.checking.value

      // @ts-expect-error mock document.modelContext
      const originalModelContext = window.document.modelContext
      // @ts-expect-error mock document.modelContext
      window.document.modelContext = { registerTool: vi.fn<() => void>() }

      const mountedCanWriteHistory: boolean[] = []
      let disposedCount = 0
      const loader = vi.fn<() => Promise<{ tag: string }>>().mockResolvedValue({ tag: 'ok' })

      try {
        // Start in checking state (cold-start auth check in flight)
        auth.authRequired.value = true
        auth.authenticated.value = true
        auth.role.value = 'admin'
        auth.userId.value = ''
        auth.checking.value = true

        const scope = effectScope()
        scope.run(() => {
          useLazyWebMCP(loader, () => {
            mountedCanWriteHistory.push(auth.canWrite.value)
            onScopeDispose(() => {
              disposedCount += 1
            })
          })
        })

        // While checking=true, loader MUST NOT even be called
        await nextTick()
        expect(loader).not.toHaveBeenCalled()

        // Cold-start resolves as direct-pass -> MUST remain dormant
        auth.role.value = 'guest'
        auth.userId.value = 'direct:jm:123'
        auth.checking.value = false
        await nextTick()
        expect(loader).not.toHaveBeenCalled()
        expect(mountedCanWriteHistory).toEqual([])

        // Switch to regular guest -> loads once and mounts with canWrite=false
        auth.userId.value = 'guest:7'
        await nextTick()
        await Promise.resolve()
        await nextTick()
        expect(loader).toHaveBeenCalledTimes(1)
        expect(mountedCanWriteHistory).toEqual([false])

        // Upgrade to curator (canWrite: false -> true) -> tears down previous scope & remounts
        auth.role.value = 'admin'
        auth.userId.value = 'curator'
        await nextTick()
        expect(disposedCount).toBe(1)
        expect(mountedCanWriteHistory).toEqual([false, true])

        // Downgrade to direct-pass -> immediately disposes active scope without remounting
        auth.role.value = 'guest'
        auth.userId.value = 'direct:jm:999'
        await nextTick()
        expect(disposedCount).toBe(2)
        expect(mountedCanWriteHistory).toEqual([false, true])

        scope.stop()
      } finally {
        auth.authRequired.value = prevAuthRequired
        auth.role.value = prevRole
        auth.authenticated.value = prevAuth
        auth.userId.value = prevUserId
        auth.checking.value = prevChecking
        // @ts-expect-error restore
        window.document.modelContext = originalModelContext
      }
    })

    it('hasWebMCPSupport only accepts document.modelContext.registerTool and ignores deprecated navigator.modelContext', () => {
      const docHost = document as unknown as { modelContext?: unknown }
      const navHost = navigator as unknown as { modelContext?: unknown }
      const originalDocContext = docHost.modelContext
      const originalNavContext = navHost.modelContext

      try {
        docHost.modelContext = undefined
        navHost.modelContext = { registerTool: vi.fn<() => void>() }
        expect(hasWebMCPSupport()).toBe(false)

        // Incomplete document.modelContext without registerTool function is rejected
        docHost.modelContext = {}
        expect(hasWebMCPSupport()).toBe(false)

        docHost.modelContext = { registerTool: vi.fn<() => void>() }
        expect(hasWebMCPSupport()).toBe(true)
      } finally {
        docHost.modelContext = originalDocContext
        navHost.modelContext = originalNavContext
      }
    })

    it('useLazyWebMCP notifies waitForToolsUntil with loading promise and cleans up partial scope when setup throws', async () => {
      const { useAuth } = await import('@/composables/useAuth')
      const auth = useAuth()
      const prevAuthRequired = auth.authRequired.value
      const prevRole = auth.role.value
      const prevAuth = auth.authenticated.value
      const prevUserId = auth.userId.value
      const prevChecking = auth.checking.value

      const docHost = document as unknown as { modelContext?: unknown }
      const originalModelContext = docHost.modelContext

      const waitForToolsUntilMock = vi.fn<(p: Promise<unknown>) => void>()
      docHost.modelContext = {
        registerTool: vi.fn<() => void>(),
        waitForToolsUntil: waitForToolsUntilMock,
      }

      let setupAttempts = 0
      let partialDisposedCount = 0
      let shouldThrow = true
      const loader = vi.fn<() => Promise<{ tag: string }>>().mockResolvedValue({ tag: 'ok' })
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      try {
        auth.authRequired.value = true
        auth.authenticated.value = true
        auth.role.value = 'guest'
        auth.userId.value = 'guest:1'
        auth.checking.value = false

        const scope = effectScope()
        scope.run(() => {
          useLazyWebMCP(loader, () => {
            setupAttempts += 1
            onScopeDispose(() => {
              partialDisposedCount += 1
            })
            if (shouldThrow) {
              throw new Error('partial registration failure')
            }
          })
        })

        expect(waitForToolsUntilMock).toHaveBeenCalledTimes(1)
        const waitedPromise = waitForToolsUntilMock.mock.calls[0]?.[0]
        expect(waitedPromise).toBeInstanceOf(Promise)
        await waitedPromise

        // Initial load threw inside setup -> partial scope must be cleaned up immediately & logged
        expect(setupAttempts).toBe(1)
        expect(partialDisposedCount).toBe(1)
        expect(warnSpy).toHaveBeenCalledTimes(1)

        // Reactive re-mount (cached loadedMod) throws -> must not leak scope or crash watcher
        auth.role.value = 'admin'
        auth.userId.value = 'curator'
        await nextTick()
        expect(setupAttempts).toBe(2)
        expect(partialDisposedCount).toBe(2)
        expect(warnSpy).toHaveBeenCalledTimes(2)

        // Subsequent clean re-mount succeeds and stays mounted until outer scope stops
        shouldThrow = false
        auth.role.value = 'guest'
        auth.userId.value = 'guest:2'
        await nextTick()
        expect(setupAttempts).toBe(3)
        expect(partialDisposedCount).toBe(2)

        scope.stop()
        expect(partialDisposedCount).toBe(3)
      } finally {
        warnSpy.mockRestore()
        auth.authRequired.value = prevAuthRequired
        auth.role.value = prevRole
        auth.authenticated.value = prevAuth
        auth.userId.value = prevUserId
        auth.checking.value = prevChecking
        docHost.modelContext = originalModelContext
      }
    })

    it('useLazyWebMCP holds a single waitForToolsUntil promise across cold-start checking and loader, settling on direct-pass or dispose', async () => {
      const { useAuth } = await import('@/composables/useAuth')
      const auth = useAuth()
      const prevAuthRequired = auth.authRequired.value
      const prevRole = auth.role.value
      const prevAuth = auth.authenticated.value
      const prevUserId = auth.userId.value
      const prevChecking = auth.checking.value

      const docHost = document as unknown as { modelContext?: unknown }
      const originalModelContext = docHost.modelContext
      const waitForToolsUntilMock = vi.fn<(p: Promise<unknown>) => void>()
      docHost.modelContext = {
        registerTool: vi.fn<() => void>(),
        waitForToolsUntil: waitForToolsUntilMock,
      }

      try {
        // 1) Cold-start checking=true -> eligible guest -> deferred loader resolves
        auth.authRequired.value = true
        auth.authenticated.value = true
        auth.role.value = 'guest'
        auth.userId.value = 'guest:10'
        auth.checking.value = true

        const deferredMod = Promise.withResolvers<{ ok: boolean }>()
        const loader = vi.fn<() => Promise<{ ok: boolean }>>(() => deferredMod.promise)
        const setupSpy = vi.fn<(mod: { ok: boolean }) => void>()

        const scope1 = effectScope()
        scope1.run(() => {
          useLazyWebMCP(loader, setupSpy)
        })

        expect(waitForToolsUntilMock).toHaveBeenCalledTimes(1)
        expect(loader).not.toHaveBeenCalled()
        const coldStartPromise = waitForToolsUntilMock.mock.calls[0]?.[0]
        expect(coldStartPromise).toBeInstanceOf(Promise)
        let coldStartSettled = false
        void coldStartPromise?.then(() => {
          coldStartSettled = true
        })

        await Promise.resolve()
        await nextTick()
        expect(coldStartSettled).toBe(false)

        // Auth probe completes -> triggers loader while keeping the same readiness promise pending
        auth.checking.value = false
        await nextTick()
        expect(loader).toHaveBeenCalledTimes(1)
        expect(waitForToolsUntilMock).toHaveBeenCalledTimes(1)
        expect(coldStartSettled).toBe(false)
        expect(setupSpy).not.toHaveBeenCalled()

        // Loader resolves -> setup mounts tools, then readiness promise settles
        deferredMod.resolve({ ok: true })
        await coldStartPromise
        expect(coldStartSettled).toBe(true)
        expect(setupSpy).toHaveBeenCalledExactlyOnceWith({ ok: true })
        scope1.stop()

        // 2) Cold-start checking=true -> resolves as direct-pass -> settles immediately without loading
        waitForToolsUntilMock.mockClear()
        const directLoader = vi.fn<() => Promise<{ ok: boolean }>>().mockResolvedValue({ ok: true })
        auth.checking.value = true
        const scope2 = effectScope()
        scope2.run(() => {
          useLazyWebMCP(directLoader, () => {})
        })
        expect(waitForToolsUntilMock).toHaveBeenCalledTimes(1)
        const directPromise = waitForToolsUntilMock.mock.calls[0]?.[0]
        auth.userId.value = 'direct:jm:42'
        auth.checking.value = false
        await nextTick()
        await directPromise
        expect(directLoader).not.toHaveBeenCalled()
        scope2.stop()

        // 3) Cold-start checking=true -> outer scope disposes before auth probe completes -> must settle without hanging
        waitForToolsUntilMock.mockClear()
        auth.userId.value = 'guest:10'
        auth.checking.value = true
        const scope3 = effectScope()
        scope3.run(() => {
          useLazyWebMCP(directLoader, () => {})
        })
        expect(waitForToolsUntilMock).toHaveBeenCalledTimes(1)
        const disposedPromise = waitForToolsUntilMock.mock.calls[0]?.[0]
        scope3.stop()
        await disposedPromise
        expect(directLoader).not.toHaveBeenCalled()
      } finally {
        auth.authRequired.value = prevAuthRequired
        auth.role.value = prevRole
        auth.authenticated.value = prevAuth
        auth.userId.value = prevUserId
        auth.checking.value = prevChecking
        docHost.modelContext = originalModelContext
      }
    })
  })
})
