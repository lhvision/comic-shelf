/**
 * @file useShelfWebMCP.ts
 * @description 书架首页视口前端模型上下文协议（WebMCP）全功能工具注册组合式函数。
 *
 * 核心设计与架构定位：
 * 1. 【案头淘书全功能操作面 (Shelf Viewport-Scoped Tools)】：
 *    在 LibraryView 挂载期间向浏览器 AI Agent 暴露淘书筛选、台词全文检索、随手翻一本与藏书直达工具；
 *    Agent 可直接发送结构化查询（关键词、标签、图源 Provider、排序维度、阅读状态）或直达指定本子详情页，
 *    无需模拟打字或在 DOM 树中寻找复杂的分类标签与搜索框。
 * 2. 【生命周期与安全隔离】：
 *    离开书架页面时工具自动销毁，避免在详情或阅读器中误触全局书架重置。
 */

import { ref } from 'vue'
import { useWebMCP } from '@vueuse/core'
import type { Router } from 'vue-router'
import { api } from '@/api/client'
import { MIN_DIALOGUE_QUERY_LENGTH } from '@/api/modules/search'
import { useAuth } from '@/composables/useAuth'
import {
  MAX_HIGHLIGHT_BOXES,
  serializeBubbleBox,
  serializeBubbleBoxes,
} from '@/composables/useReaderBubble'
import { useShelfState } from '@/composables/useShelfState'
import { useLibraryStore } from '@/stores/library'
import { MAX_LIBRARY_FILTER_TAGS } from '@/utils/libraryFilterCore'
import type { ComicSource, ReadingStatus, RemoteComicSource, SortKey } from '@/types'

const ALLOWED_REMOTE_IMPORT_SOURCES = [
  'jm',
  'picacg',
  'copymanga',
] as const satisfies readonly RemoteComicSource[]

function assertAllowedWebMcpImportSource(
  rawSource: unknown,
): asserts rawSource is RemoteComicSource {
  if (rawSource === 'local') {
    throw new Error(
      'WebMCP 已禁用服务器本地路径导入（source: "local"），仅支持远端图源 Provider (source: "jm" | "picacg" | "copymanga")。',
    )
  }
  if (
    typeof rawSource !== 'string' ||
    !ALLOWED_REMOTE_IMPORT_SOURCES.includes(rawSource as RemoteComicSource)
  ) {
    throw new Error(
      '收录漫画必须显式指定远端来源 Provider (source: "jm" | "picacg" | "copymanga")，为杜绝多平台车号冲突，系统已不再提供隐式猜测。',
    )
  }
}

/**
 * `useShelfWebMCP` 依赖项契约
 */
export interface UseShelfWebMCPOptions {
  /** 路由实例，用于页面跳转 */
  router: Router
  /** 批量收录单本执行间隔（默认 5000ms） */
  throttleDelayMs?: number
}

import type { WebMCPComposableReturn } from '@/types'

export type UseShelfWebMCPReturn = WebMCPComposableReturn<
  | 'searchComicsTool'
  | 'searchDialogueTool'
  | 'searchImageTool'
  | 'pickRandomTool'
  | 'openComicTool'
  | 'readComicTool'
  | 'importComicTool'
  | 'batchImportComicsTool'
>

const DEFAULT_THROTTLE_DELAY_MS = 5000
const MAX_BATCH_IMPORT_ITEMS = 50
/** 与后端 `/api/search/image` 对齐的上传体积上限（15 MiB） */
const MAX_SEARCH_IMAGE_BYTES = 15 * 1024 * 1024

/** 校验并规范化以图搜图 data: URI 的 MIME 类型；依 RFC 2397 省略媒体类型时视为 text/plain 并拒绝矢量或脚本 */
function normalizeSearchImageMime(rawMime: string): string {
  const baseMime = (rawMime.split(';', 1)[0] ?? '').trim().toLowerCase() || 'text/plain'
  if (
    (!baseMime.startsWith('image/') && baseMime !== 'application/octet-stream') ||
    baseMime.startsWith('image/svg')
  ) {
    throw new Error(`不支持的图像 MIME 类型: ${baseMime}`)
  }
  return baseMime
}

/**
 * 将 Base64 字符串或 Data URI 解码为用于以图搜图上传的 File 对象。
 * 对 Base64 载荷直接使用原生 Uint8Array.fromBase64 同步解码，免除 fetch/atob 循环。
 *
 * @param input 裸 Base64 或 data: URI 字符串
 * @returns 解码后的图像 File 实例
 */
async function decodeSearchImageFile(input: string): Promise<File> {
  const trimmed = input.trim()
  if (trimmed.length > MAX_SEARCH_IMAGE_BYTES * 2) {
    throw new Error('图片体积超过 15MB 限制。')
  }
  let base64Payload = trimmed
  let mime = 'image/jpeg'

  if (/^data:/i.test(trimmed)) {
    const commaIdx = trimmed.indexOf(',')
    if (commaIdx < 0) {
      throw new Error('无效的 data: URI（缺少逗号分隔符）。')
    }
    const header = trimmed.slice(5, commaIdx)
    if (!/;\s*base64$/i.test(header)) {
      // 依 RFC 2397 先于 fetch 校验已声明的媒体类型，阻断非 Base64 SVG/脚本或空媒体类型 data URI 进入读取阶段
      normalizeSearchImageMime(header)
      const res = await fetch(trimmed)
      const blob = await res.blob()
      if (blob.size === 0) throw new Error('图片数据为空。')
      if (blob.size > MAX_SEARCH_IMAGE_BYTES) throw new Error('图片体积超过 15MB 限制。')
      return new File([blob], 'search.jpg', {
        type: normalizeSearchImageMime(blob.type || header),
      })
    }
    mime = normalizeSearchImageMime(header)
    base64Payload = trimmed.slice(commaIdx + 1)
  }

  let bytes: Uint8Array<ArrayBuffer>
  try {
    bytes = Uint8Array.fromBase64(base64Payload)
  } catch (err) {
    throw new Error('图片 Base64 编码格式无效。', { cause: err })
  }
  if (bytes.byteLength === 0) {
    throw new Error('图片 Base64 数据为空。')
  }
  if (bytes.byteLength > MAX_SEARCH_IMAGE_BYTES) {
    throw new Error('图片体积超过 15MB 限制。')
  }
  return new File([bytes], 'search.jpg', { type: mime })
}

/**
 * 在书架视图生命周期内注册 WebMCP 淘书、检索与直达全功能工具集
 */
export function useShelfWebMCP(options: UseShelfWebMCPOptions): UseShelfWebMCPReturn {
  const { router, throttleDelayMs = DEFAULT_THROTTLE_DELAY_MS } = options
  const shelfState = useShelfState()
  const store = useLibraryStore()
  const { canWrite, isDirectPass } = useAuth()

  // 单本沙箱临时受访者：彻底关停 WebMCP，避免外部自动化脚本穿透与高频抓取
  if (isDirectPass.value) {
    return {
      isSupported: ref(false),
    }
  }

  // 工具 1: 书架多维淘书与全字段检索
  const searchComicsTool = useWebMCP({
    name: 'shelf_search_comics',
    description:
      '多维检索与过滤书架中的漫画藏书。支持按标题/作者关键词、单标签/多标签组合、排序规则、红心收藏标记以及阅读进度综合筛选',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: {
          type: 'string',
          description: '搜索关键词（模糊匹配漫画标题、作者名称或车号 ID）',
        },
        tag: {
          type: 'string',
          description: '单个分类题材标签（例如 "同人", "恋爱", "动作"）',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: '多标签复合筛选列表（多标签取交集 AND 筛选）',
        },
        sortBy: {
          type: 'string',
          enum: ['recent', 'title', 'pages', 'cached'],
          description:
            '书架排序维度：recent(最近收录), title(标题名称), pages(页数多少), cached(存档完整度)',
        },
        favoritesOnly: {
          type: 'boolean',
          description: '是否仅展示已加入红心收藏的漫画',
        },
        readingStatus: {
          type: 'string',
          enum: ['all', 'reading', 'completed', 'unread'],
          description:
            '按阅读进度筛选：all(全部藏书), reading(在读中), completed(已读完归档), unread(未读新入)',
        },
        reset: {
          type: 'boolean',
          description: '在应用新条件前是否先清空重置当前已有筛选过滤条件（默认 false）',
        },
      },
    },
    async execute(args) {
      const { keyword, tag, tags, sortBy, favoritesOnly, readingStatus, reset } = (args ?? {}) as {
        keyword?: string
        tag?: string
        tags?: string[]
        sortBy?: SortKey
        favoritesOnly?: boolean
        readingStatus?: ReadingStatus
        reset?: boolean
      }

      if (reset) {
        shelfState.resetShelfFilters()
      }

      if (typeof keyword === 'string') {
        shelfState.search.value = keyword.trim()
      }
      if (Array.isArray(tags)) {
        shelfState.activeTags.value = tags
          .map((t) => String(t).trim())
          .filter(Boolean)
          .slice(0, MAX_LIBRARY_FILTER_TAGS)
      } else if (typeof tag === 'string') {
        if (tag.trim() === '') {
          shelfState.activeTags.value = []
        } else {
          shelfState.activeTags.value = [tag.trim()]
        }
      }
      if (sortBy === 'recent' || sortBy === 'title' || sortBy === 'pages' || sortBy === 'cached') {
        shelfState.sortBy.value = sortBy
      }
      if (typeof favoritesOnly === 'boolean') {
        shelfState.favoritesOnly.value = favoritesOnly
      }
      if (
        readingStatus === 'all' ||
        readingStatus === 'reading' ||
        readingStatus === 'completed' ||
        readingStatus === 'unread'
      ) {
        shelfState.readingStatus.value = readingStatus
      }

      return {
        success: true,
        message: '已成功更新书架检索过滤条件',
        currentFilters: {
          keyword: shelfState.search.value,
          tags: shelfState.activeTags.value,
          sortBy: shelfState.sortBy.value,
          favoritesOnly: shelfState.favoritesOnly.value,
          readingStatus: shelfState.readingStatus.value,
        },
      }
    },
  })

  // 工具 2: 全库分镜台词全文检索（SQLite FTS5）
  const searchDialogueTool = useWebMCP({
    name: 'shelf_search_dialogue',
    description:
      '基于 SQLite FTS5 全文索引，在全站漫画分镜中全文检索台词与对话，并返回匹配的漫画画页与气泡坐标',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: `要检索的台词或对白关键词（至少 ${MIN_DIALOGUE_QUERY_LENGTH} 个字符）`,
        },
        source: {
          type: 'string',
          description: '可选的图源 Provider 过滤（如 "jm", "local", "picacg"）',
        },
        limit: {
          type: 'number',
          description: '最大返回匹配条数（默认 10）',
        },
      },
      required: ['query'],
    },
    async execute(args) {
      const {
        query,
        source,
        limit = 10,
      } = (args ?? {}) as {
        query?: string
        source?: string
        limit?: number
      }
      const trimmed = (query ?? '').trim()
      if (trimmed.length < MIN_DIALOGUE_QUERY_LENGTH) {
        throw new Error(`台词搜索关键词至少需要 ${MIN_DIALOGUE_QUERY_LENGTH} 个字符。`)
      }

      const response = await api.searchDialogue(trimmed, source, limit)
      return {
        success: true,
        total: response.total,
        matches: response.results.map((item) => ({
          source: item.source,
          source_id: item.source_id,
          title: item.title,
          page_index: item.page_index,
          dialogue_text: item.text,
          bubble_box: item.box,
          bubble_count: item.bubble_count,
          other_boxes: item.other_boxes,
          rank_score: item.rank_score,
        })),
      }
    },
  })

  // 工具 3: 随手翻一本（随机挑选）
  const pickRandomTool = useWebMCP({
    name: 'shelf_pick_random',
    description:
      '从当前书架藏书中随机淘选一本漫画。支持限定已收藏或特定图源，并可选择直达详情页或直接进入阅读器',
    inputSchema: {
      type: 'object',
      properties: {
        favoritesOnly: {
          type: 'boolean',
          description: '是否仅在红心收藏的漫画中随机抽选（默认 false）',
        },
        source: {
          type: 'string',
          enum: ['jm', 'picacg', 'local', 'copymanga'],
          description: '可选限定图源平台（如 "jm" | "picacg" | "local" | "copymanga"）',
        },
        openReader: {
          type: 'boolean',
          description:
            '是否直接打开阅读器开始阅读（true 直达阅读器，false 直达详情页，默认 false）',
        },
      },
    },
    async execute(args) {
      const { favoritesOnly, source, openReader } = (args ?? {}) as {
        favoritesOnly?: boolean
        source?: string
        openReader?: boolean
      }

      let candidates = store.items || []
      if (favoritesOnly) {
        candidates = candidates.filter((item) => item.favorite)
      }
      if (source) {
        candidates = candidates.filter((item) => item.source === source)
      }

      if (candidates.length === 0) {
        throw new Error('未找到符合条件的候选漫画。')
      }
      const randomIndex = Math.floor(Math.random() * candidates.length)
      const picked = candidates[randomIndex]
      if (!picked) {
        throw new Error('随机抽选漫画失败。')
      }

      if (openReader) {
        await router.push({
          path: `/comic/${encodeURIComponent(picked.source)}/${encodeURIComponent(picked.source_id)}/read/1`,
        })
      } else {
        await router.push({
          name: 'comic-detail',
          params: { source: picked.source, sourceId: picked.source_id },
        })
      }

      return {
        success: true,
        message: `已随机淘选漫画《${picked.title}》（${picked.source}/${picked.source_id}）并${openReader ? '进入阅读器' : '进入详情页'}`,
        comic: {
          source: picked.source,
          source_id: picked.source_id,
          title: picked.title,
          page_count: picked.page_count,
        },
      }
    },
  })

  // 工具 4: 打开指定藏书详情
  const openComicTool = useWebMCP({
    name: 'shelf_open_comic',
    description: '通过图源 Provider 和漫画车号 ID 直达打开指定漫画的详情页或章节子路由页',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description: '漫画图源 Provider（例如 "jm", "local", "picacg"）',
        },
        source_id: {
          type: 'string',
          description: '漫画唯一车号或作品 ID',
        },
        chapter_id: {
          type: 'string',
          description: '可选直达的章节 ID（例如 "c1", "c2"）',
        },
      },
      required: ['source', 'source_id'],
    },
    async execute(args) {
      const { source, source_id, chapter_id } = (args ?? {}) as {
        source?: string
        source_id?: string
        chapter_id?: string
      }
      if (!source || !source_id) {
        throw new Error('参数 "source" 与 "source_id" 均为必填项。')
      }

      if (chapter_id) {
        await router.push({
          name: 'comic-chapter',
          params: { source, sourceId: source_id, chapterId: chapter_id },
        })
      } else {
        await router.push({
          name: 'comic-detail',
          params: { source, sourceId: source_id },
        })
      }

      return {
        success: true,
        message: `已导航直达漫画 ${source}/${source_id}${chapter_id ? ` 章节 ${chapter_id}` : ''} 页面`,
      }
    },
  })

  // 工具 5: 直达阅读器指定画页与分镜气泡
  const readComicTool = useWebMCP({
    name: 'shelf_read_comic',
    description:
      '直接从书架打开指定漫画并跳转到特定画页阅读，可附带对白气泡坐标进行高亮聚焦（非常适合台词搜索命中后一键直达分镜）',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description: '漫画图源 Provider（例如 "jm", "local", "picacg"）',
        },
        source_id: {
          type: 'string',
          description: '漫画唯一车号或作品 ID',
        },
        page: {
          type: 'number',
          description: '目标画页的 1-based 全局页码（默认第 1 页）',
        },
        fromBeginning: {
          type: 'boolean',
          description: '是否强制从第 1 页开始（忽略上次历史进度）',
        },
        chapter_id: {
          type: 'string',
          description: '可选指定章节 ID',
        },
        bubble_box: {
          type: 'array',
          items: { type: 'number' },
          description: '可选的对白气泡归一化坐标 [ymin, xmin, ymax, xmax]（0..1 范围）',
        },
        other_boxes: {
          type: 'array',
          items: { type: 'array', items: { type: 'number' } },
          // 前端这份与阅读器解析侧共用 MAX_HIGHLIGHT_BOXES；后端 MAX_PAGE_BOXES（检索结果与
          // MCP 直达链接的封顶）同值但互不引用，改封顶要前后端各改一处
          maxItems: MAX_HIGHLIGHT_BOXES - 1,
          description: `可选：同页其余命中气泡坐标列表（最多 ${MAX_HIGHLIGHT_BOXES - 1} 组），阅读器只作静态描边`,
        },
        bubble_text: {
          type: 'string',
          description: '可选的对白台词文本片段',
        },
      },
      required: ['source', 'source_id'],
    },
    async execute(args) {
      const { source, source_id, page, chapter_id, bubble_box, other_boxes, bubble_text } = (args ??
        {}) as {
        source?: string
        source_id?: string
        page?: number
        chapter_id?: string
        bubble_box?: number[]
        other_boxes?: number[][]
        bubble_text?: string
      }
      if (!source || !source_id) {
        throw new Error('参数 "source" 与 "source_id" 均为必填项。')
      }

      const targetPage = typeof page === 'number' && page >= 1 ? page : 1
      const queryObj: Record<string, string> = { page: String(targetPage) }
      if (chapter_id) {
        queryObj.chapter = chapter_id
      }
      const boxParam = serializeBubbleBox(bubble_box)
      if (boxParam) {
        queryObj.bubble_box = boxParam
      }
      const others = serializeBubbleBoxes(other_boxes)
      if (others) {
        queryObj.bubble_boxes = others
      }
      if (bubble_text) {
        queryObj.bubble_text = bubble_text
      }
      if (boxParam || bubble_text || others) {
        queryObj.highlight_bubble = '1'
      }

      await router.push({
        path: `/comic/${encodeURIComponent(source)}/${encodeURIComponent(source_id)}/read/${targetPage}`,
        query: queryObj,
      })

      return {
        success: true,
        message: `已直达漫画 ${source}/${source_id} 第 ${targetPage} 页阅读器${bubble_text ? ` 并高亮气泡：“${bubble_text}”` : ''}`,
        source,
        source_id,
        page: targetPage,
      }
    },
  })

  // 工具 6: 全库以图搜图（基于视觉向量特征检索画页与相似度）
  const searchImageTool = useWebMCP({
    name: 'shelf_search_image',
    description:
      '通过传入图片的 Base64 编码数据在全站漫画库中进行以图搜图（视觉向量匹配），精准定位到所属漫画、画页页码及相似度评分',
    inputSchema: {
      type: 'object',
      properties: {
        image_base64: {
          type: 'string',
          description: '待检索图片的 Base64 编码字符串（支持带或不带 data:image/...;base64, 前缀）',
        },
      },
      required: ['image_base64'],
    },
    async execute(args) {
      const { image_base64 } = (args ?? {}) as { image_base64?: string }
      if (!image_base64 || !image_base64.trim()) {
        throw new Error('参数 "image_base64" 为必填项。')
      }

      const file = await decodeSearchImageFile(image_base64)
      const results = await api.imageSearch(file)
      return {
        success: true,
        total: results.length,
        matches: results.map((item) => ({
          source: item.source,
          source_id: item.source_id,
          page_index: item.page_index,
          is_cover: item.is_cover,
          similarity: `${Math.round(item.score * 100)}%`,
          score: item.score,
        })),
      }
    },
  })

  // Helper: 单本收录底层逻辑（由 shelf_import_comic 与 shelf_batch_import_comics 共享）
  async function importOneComic(opts: {
    inputVal: string
    rawSource?: ComicSource
    prefetch_all?: boolean
    prefetch_covers?: number
    favorite?: boolean
    tags?: string[]
  }): Promise<{
    source: string
    source_id: string
    title: string
    page_count: number
    from_cache: boolean
    favorite: boolean
    warnings?: string[]
  }> {
    const {
      inputVal,
      rawSource,
      prefetch_all = false,
      prefetch_covers = 4,
      favorite = false,
      tags = [],
    } = opts

    assertAllowedWebMcpImportSource(rawSource)

    const result = await store.importComic({
      id: inputVal,
      source: rawSource,
      prefetch_covers: typeof prefetch_covers === 'number' ? prefetch_covers : 4,
      prefetch_all: Boolean(prefetch_all),
    })
    const importedSource = result.meta.source
    const importedSourceId = result.meta.source_id
    const importedTitle = result.meta.title
    const pageCount = result.meta.page_count
    const fromCache = result.from_cache

    const warnings: string[] = []
    let favorited = false

    // 仅在非本地缓存跳过的新收录条目上执行后续标记与追加标签（已存在条目保持原样，不篡改已有元数据）
    if (!fromCache) {
      if (favorite) {
        try {
          await api.setFavorite(importedSource, importedSourceId, true)
          store.setFavoriteLocal(importedSource, importedSourceId, true)
          favorited = true
        } catch (err) {
          warnings.push(`标记喜欢失败: ${err instanceof Error ? err.message : String(err)}`)
        }
      }

      if (Array.isArray(tags) && tags.length > 0) {
        try {
          const detailRes = await api.detail(importedSource, importedSourceId)
          const mergedTags = Array.from(new Set([...(detailRes.meta.tags || []), ...tags]))
          await api.updateMetadata(importedSource, importedSourceId, { tags: mergedTags })
        } catch (err) {
          warnings.push(`追加标签失败: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    } else if (favorite || (Array.isArray(tags) && tags.length > 0)) {
      warnings.push('已在书库中，未改动已有的红心与标签')
    }

    return {
      source: importedSource,
      source_id: importedSourceId,
      title: importedTitle,
      page_count: pageCount,
      from_cache: fromCache,
      favorite: favorited,
      warnings: warnings.length > 0 ? warnings : undefined,
    }
  }

  // 工具 7: 收录/导入新漫画至本地书库（仅馆长权限注册，且严格隔离仅允许远端图源，禁止宿主机本地路径导入）
  const importComicTool = canWrite.value
    ? useWebMCP({
        name: 'shelf_import_comic',
        description:
          '将远端漫画收录导入至本地书库。支持禁漫车号、哔咔画卷 ID/分享链接、拷贝漫画 Slug/分享链接；必须显式指定远端图源 Provider（jm、picacg 或 copymanga），严禁省略以避免跨平台车号冲突；支持后台离线全本预缓存、初始标签设定与收藏联动',
        inputSchema: {
          type: 'object',
          properties: {
            source: {
              type: 'string',
              enum: ['jm', 'picacg', 'copymanga'],
              description:
                '必须显式指定的远端图源 Provider（"jm"、"picacg" 或 "copymanga"），严禁省略以避免跨平台车号冲突',
            },
            id: {
              type: 'string',
              description:
                '漫画车号、作品 ID 或分享链接（例如禁漫 "523607" 或 "JM523607"、哔咔 24 位 ID 或分享链接、拷贝漫画 Slug）',
            },
            source_id: {
              type: 'string',
              description: '（兼容别名，推荐使用 id）与 id 等效的漫画唯一作品标识符',
            },
            prefetch_all: {
              type: 'boolean',
              description: '收录后是否立即在后台启动全本离线预缓存任务（默认 false）',
            },
            prefetch_covers: {
              type: 'number',
              description: '首次收录时即时预热的封面张数（默认 4）',
            },
            favorite: {
              type: 'boolean',
              description: '收录成功后是否自动加入红心喜欢（默认 false）',
            },
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: '可选为收录漫画追加的初始自定义分类标签列表',
            },
            open_after: {
              type: 'boolean',
              description: '收录成功后是否自动导航跳转至该漫画的详情页（默认 false）',
            },
          },
          required: ['source'],
        },
        async execute(args) {
          const rawArgs = (args ?? {}) as {
            id?: string
            source_id?: string
            source?: ComicSource
            local_path?: unknown
            prefetch_all?: boolean
            prefetch_covers?: number
            favorite?: boolean
            tags?: string[]
            open_after?: boolean
          }

          if (rawArgs.local_path !== undefined && rawArgs.local_path !== '') {
            throw new Error(
              'WebMCP 已禁用服务器本地路径导入（local_path / source: "local"），仅支持远端图源 Provider (source: "jm" | "picacg" | "copymanga")。',
            )
          }

          const {
            id,
            source_id,
            source: rawSource,
            prefetch_all = false,
            prefetch_covers = 4,
            favorite = false,
            tags = [],
            open_after = false,
          } = rawArgs

          assertAllowedWebMcpImportSource(rawSource)

          const inputVal = (source_id || id || '').trim()
          if (!inputVal) {
            throw new Error('请提供漫画车号或作品 ID（id / source_id）。')
          }

          const res = await importOneComic({
            inputVal,
            rawSource,
            prefetch_all,
            prefetch_covers,
            favorite,
            tags,
          })

          await store.load()

          // 后续动作: 自动跳转详情页
          if (open_after) {
            await router.push({
              name: 'comic-detail',
              params: { source: res.source, sourceId: res.source_id },
            })
          }

          return {
            success: true,
            message: `已成功收录漫画《${res.title}》（${res.source}/${res.source_id}，共 ${res.page_count} 页）`,
            comic: {
              source: res.source,
              source_id: res.source_id,
              title: res.title,
              page_count: res.page_count,
              from_cache: res.from_cache,
              favorite: res.favorite,
              warnings: res.warnings,
            },
          }
        },
      })
    : undefined

  // 批量收录单例互斥锁：防止并发调用导致风控节流失效与竞态冲突
  let isBatchRunning = false

  // 工具 8: 批量收录/导入新漫画至本地书库（仅馆长权限注册，仅允许远端图源）
  const batchImportComicsTool = canWrite.value
    ? useWebMCP({
        name: 'shelf_batch_import_comics',
        description:
          '批量收录导入多部远端漫画至本地书库。单次批量严格同源，必须显式指定统一远端图源 Provider（jm、picacg 或 copymanga）；支持传入以换行、逗号或分号分隔的车号列表纯文本（例如 "JM523607, JM123456" 或多行粘贴）；内部以 5 秒安全间隔串行执行防风控；单本失败隔离容错，返回结构化汇总报告',
        inputSchema: {
          type: 'object',
          properties: {
            source: {
              type: 'string',
              enum: ['jm', 'picacg', 'copymanga'],
              description:
                '必须显式指定的统一远端图源 Provider（"jm"、"picacg" 或 "copymanga"）。单次批量严格同源，严禁省略以避免跨平台车号冲突',
            },
            items: {
              type: 'string',
              description:
                '待收录的漫画车号、作品 ID 或分享链接列表。支持以换行、逗号或分号分隔的纯文本（例如 "JM523607, JM123456" 或多行粘贴）',
            },
            prefetch_all: {
              type: 'boolean',
              description: '收录后是否在后台启动全本离线预缓存任务（默认 false）',
            },
            prefetch_covers: {
              type: 'number',
              description: '首次收录时即时预热的封面张数（默认 4）',
            },
            favorite: {
              type: 'boolean',
              description: '收录成功后是否自动加入红心喜欢（默认 false）',
            },
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: '可选为收录漫画追加的初始自定义分类标签列表',
            },
          },
          required: ['items', 'source'],
        },
        async execute(args) {
          if (isBatchRunning) {
            throw new Error(
              '当前已有批量收录任务正在执行中，请等待其执行完成，严禁并发请求以防图源风控。',
            )
          }
          isBatchRunning = true
          try {
            const {
              items: rawInput = '',
              source: rawSource,
              prefetch_all = false,
              prefetch_covers = 4,
              favorite = false,
              tags = [],
            } = (args ?? {}) as {
              items?: string
              source?: ComicSource
              prefetch_all?: boolean
              prefetch_covers?: number
              favorite?: boolean
              tags?: string[]
            }

            assertAllowedWebMcpImportSource(rawSource)

            const candidateList = String(rawInput ?? '')
              .split(/[\n,;，；\t]+/)
              .map((s) =>
                s
                  .trim()
                  .replace(/^(?:[-*•]\s*|\d+[.、)）]\s*)/, '')
                  .trim(),
              )
              .filter(Boolean)

            const items = Array.from(new Set(candidateList))
            if (items.length === 0) {
              throw new Error('未提供有效的漫画车号或作品标识列表（items 不能为空）。')
            }
            if (items.length > MAX_BATCH_IMPORT_ITEMS) {
              throw new Error(
                `单次批量收录上限为 ${MAX_BATCH_IMPORT_ITEMS} 本（当前提交 ${items.length} 本），请分批提交以避免图源风控。`,
              )
            }

            const results: Array<{
              id: string
              status: 'success' | 'skipped' | 'failed'
              title?: string
              source?: string
              source_id?: string
              page_count?: number
              warnings?: string[]
              error?: string
            }> = []

            for (let i = 0; i < items.length; i++) {
              const inputVal = items[i]
              if (!inputVal) continue

              if (i > 0 && throttleDelayMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, throttleDelayMs))
              }

              try {
                const res = await importOneComic({
                  inputVal,
                  rawSource,
                  prefetch_all,
                  prefetch_covers,
                  favorite,
                  tags,
                })

                results.push({
                  id: inputVal,
                  status: res.from_cache ? 'skipped' : 'success',
                  title: res.title,
                  source: res.source,
                  source_id: res.source_id,
                  page_count: res.page_count,
                  warnings: res.warnings,
                })
              } catch (err) {
                results.push({
                  id: inputVal,
                  status: 'failed',
                  error: err instanceof Error ? err.message : String(err),
                })
              }
            }

            await store.load()

            const succeeded = results.filter((r) => r.status === 'success').length
            const skipped = results.filter((r) => r.status === 'skipped').length
            const failed = results.filter((r) => r.status === 'failed').length
            const warned = results.filter((r) => r.warnings?.length).length

            return {
              total: items.length,
              succeeded,
              skipped,
              failed,
              message: `批量收录完成：共 ${items.length} 本，成功 ${succeeded} 本，跳过已存在 ${skipped} 本，失败 ${failed} 本${warned > 0 ? `，其中 ${warned} 本有警告（见 results[].warnings）` : ''}。`,
              results,
            }
          } finally {
            isBatchRunning = false
          }
        },
      })
    : undefined

  return {
    isSupported: searchComicsTool.isSupported,
    searchComicsTool,
    searchDialogueTool,
    searchImageTool,
    pickRandomTool,
    openComicTool,
    readComicTool,
    importComicTool,
    batchImportComicsTool,
  }
}
