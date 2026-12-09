/**
 * @file http.ts
 * @description 底层 HTTP 传输与拦截器基础设施（HTTP Transport & Signal Composition）。
 *
 * 核心设计：
 * 1. 【Cookie 会话与访客漫游口令拦截】：馆长与单本直达会话完全依托同源 HttpOnly Cookie，
 *    LocalStorage 仅保存持证访客漫游口令（自动拒写/忽略 `cs_curator_*` 会话令牌），并集中广播全局 401 / 登录成功事件；
 * 2. 【受控超时与原生复合信号 (combineSignals)】：
 *    利用 Baseline 2024 `AbortSignal.any()` 实现超时与外部取消信号的底层无样板合成，
 *    并在请求兑现后立即 `clearTimeout` 释放定时器，杜绝内存泄漏；
 * 3. 【声明式 URL 查询参数组装 (buildQueryString)】：
 *    纯函数过滤 `undefined`、`null` 与空白字符串，支持数组转逗号字符串。
 */

import { useMemoize, type UseMemoizeCache } from '@vueuse/core'
import { decodeCompactDetail, type CompactComicDetailWire } from '@/utils/compactDetail'
import type { ComicDetail, ProviderInfo } from '@/types'

export const BASE = '/api'
export const COVER_RUNTIME_CACHE_NAME = 'manga-images-covers-cache'
const TOKEN_STORAGE_KEY = 'comic-shelf:auth-token'
const CURATOR_SESSION_TOKEN_PREFIX = 'cs_curator_'
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000

/**
 * 从本地存储读取当前鉴权 Token
 */
export function getStoredToken(): string {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

/**
 * 设置或清理本地存储的访客漫游口令（禁止持久化 `cs_curator_*` 馆长会话令牌）
 */
export function setStoredToken(token: string): void {
  try {
    if (token && !token.startsWith(CURATOR_SESSION_TOKEN_PREFIX)) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token)
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY)
    }
  } catch {
    // 忽略私密模式下的存储异常
  }
}

export type UnauthorizedHandler = () => void | Promise<void>
const unauthorizedHandlers = new Set<UnauthorizedHandler>()

export type SessionResetHandler = () => void | Promise<void>
const sessionResetHandlers = new Set<SessionResetHandler>()

/**
 * 注册全局会话清理回调监听（登出、401 失活或同标签页身份切换时统一清空敏感内存状态）
 */
export function onSessionReset(handler: SessionResetHandler): () => void {
  sessionResetHandlers.add(handler)
  return () => sessionResetHandlers.delete(handler)
}

let pendingCoverCachePurge: Promise<void> | null = null

/**
 * 清除 Service Worker 运行时封面缓存（`manga-images-covers-cache`），
 * 防止登出、401 失活、跨身份切换或进入单本直达沙箱后私密藏书封面经 PWA `CacheFirst` 泄漏。
 */
export function purgeCoverRuntimeCache(): Promise<void> {
  if (typeof caches === 'undefined') return Promise.resolve()
  if (pendingCoverCachePurge) return pendingCoverCachePurge
  pendingCoverCachePurge = caches
    .delete(COVER_RUNTIME_CACHE_NAME)
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      pendingCoverCachePurge = null
    })
  return pendingCoverCachePurge
}

/**
 * 广播全局会话清理事件并清空全量 API 内存缓存与运行时封面缓存
 */
export function notifySessionReset(): void {
  clearApiCaches()
  void purgeCoverRuntimeCache()
  for (const handler of sessionResetHandlers) {
    Promise.try(handler).catch(() => {})
  }
}

/**
 * 注册全局 401 未授权回调监听
 */
export function onUnauthorized(handler: UnauthorizedHandler): () => void {
  unauthorizedHandlers.add(handler)
  return () => unauthorizedHandlers.delete(handler)
}

/**
 * 广播 401 未授权事件（先行触发全局会话清理以防敏感单例状态残留）
 */
export function notifyUnauthorized(): void {
  notifySessionReset()
  for (const handler of unauthorizedHandlers) {
    Promise.try(handler).catch(() => {})
  }
}

export type AuthSuccessHandler = () => void | Promise<void>
const authSuccessHandlers = new Set<AuthSuccessHandler>()

/**
 * 注册登录成功全局回调监听
 */
export function onAuthSuccess(handler: AuthSuccessHandler): () => void {
  authSuccessHandlers.add(handler)
  return () => authSuccessHandlers.delete(handler)
}

export type QueryParamValue = string | number | boolean | null | undefined
export type QueryParams = Record<string, QueryParamValue | QueryParamValue[]>

export type FetchPriority = 'high' | 'low' | 'auto'

/**
 * 统一请求选项配置
 */
export interface RequestOptions {
  /** 外部主动取消信号 */
  signal?: AbortSignal
  /** 是否跳过本地内存缓存（如详情页强制刷新） */
  bypassCache?: boolean
  /** 超时毫秒数（默认 15000ms） */
  timeoutMs?: number
  /** URL 查询参数字典 */
  params?: QueryParams
  /** 跳过全局 401 钩子（登录/认领/注销自身返回 401 时避免触发重认证循环） */
  skipUnauthorizedHook?: boolean
  /** Fetch 优先级提示（MWG `deprioritize-background-fetches`，后台探测/预取传入 `'low'`） */
  priority?: FetchPriority
}

/**
 * 统一 API 业务异常类
 */
export class ApiError extends Error {
  status: number
  detail: string

  constructor(status: number, detail: string) {
    super(detail)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }
}

/**
 * 聚合请求超时信号与调用方的主动取消信号。
 *
 * 架构考量（避坑防泄漏）：
 * 1. 超时控制采用 `AbortController` + `clearTimeout(timer)` 可控生命周期，避免 `AbortSignal.timeout()` 在短命 RPC 结束后挂满悬空定时器；
 * 2. 信号合成直接使用原生 `AbortSignal.any()`（Chrome 116+ / Safari 17.4+），由引擎底层调度。
 */
export function combineSignals(
  timeoutMs: number,
  callerSignal?: AbortSignal | null,
): { signal: AbortSignal; cleanup: () => void } {
  if (callerSignal?.aborted) {
    return { signal: callerSignal, cleanup: () => {} }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new DOMException('请求超时，请重试', 'TimeoutError'))
  }, timeoutMs)

  const cleanup = () => {
    clearTimeout(timer)
  }

  if (!callerSignal) {
    return { signal: controller.signal, cleanup }
  }

  return {
    signal: AbortSignal.any([controller.signal, callerSignal]),
    cleanup,
  }
}

/**
 * 纯函数：声明式过滤对象中的 undefined、null、空字符串与空白字符串，
 * 将数组展开为逗号分隔字符串，生成符合规范的 URL 查询字符串。
 */
export function buildQueryString(params?: QueryParams): string {
  if (!params) return ''
  const entries: [string, string][] = []
  for (const [key, val] of Object.entries(params)) {
    if (val === undefined || val === null || val === '') continue
    if (Array.isArray(val)) {
      const filtered = val
        .map((item) => (item !== undefined && item !== null ? String(item).trim() : ''))
        .filter(Boolean)
      if (filtered.length > 0) {
        entries.push([key, filtered.join(',')])
      }
    } else {
      const str = String(val).trim()
      if (str !== '') {
        entries.push([key, str])
      }
    }
  }
  if (entries.length === 0) return ''
  return new URLSearchParams(entries).toString()
}

/**
 * 发送标准 HTTP 请求并执行 JSON 解析与错误处理
 */
export async function request<T>(
  path: string,
  init?: RequestInit,
  options?: RequestOptions,
): Promise<T> {
  const headers = new Headers(init?.headers)
  if (!headers.has('Content-Type') && !(init?.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json')
  }

  const token = getStoredToken()
  if (token && !token.startsWith(CURATOR_SESSION_TOKEN_PREFIX) && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`)
  }

  const timeout = options?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const callerSignal = options?.signal ?? init?.signal
  const { signal, cleanup } = combineSignals(timeout, callerSignal)

  let fullPath = `${BASE}${path}`
  if (options?.params) {
    const qs = buildQueryString(options.params)
    if (qs) {
      fullPath += (fullPath.includes('?') ? '&' : '?') + qs
    }
  }

  try {
    const fetchInit: RequestInit & { priority?: FetchPriority } = {
      ...init,
      headers,
      signal,
      credentials: init?.credentials ?? 'same-origin',
    }
    if (options?.priority) {
      fetchInit.priority = options.priority
    }
    const response = await fetch(fullPath, fetchInit)

    if (!response.ok) {
      if (response.status === 401 && !options?.skipUnauthorizedHook) {
        notifyUnauthorized()
      }
      let detail = `请求失败（${response.status}）`
      try {
        const body = (await response.json()) as { detail?: string; message?: string }
        detail = body.detail || body.message || detail
      } catch {
        /* keep default message */
      }
      throw new ApiError(response.status, detail)
    }

    return (await response.json()) as T
  } finally {
    cleanup()
  }
}

/** `memoizedDetail` 内存 LRU 缓存条目上限，防止长生命周期标签页/PWA 内存无界增长 */
export const MAX_MEMOIZED_DETAIL_ENTRIES = 50

const detailMemoStore = new Map<string, Promise<ComicDetail>>()
const resolvedDetailStore = new Map<string, ComicDetail>()

const boundedDetailCache: UseMemoizeCache<string, Promise<ComicDetail>> = {
  get(key) {
    const entry = detailMemoStore.get(key)
    if (entry !== undefined) {
      detailMemoStore.delete(key)
      detailMemoStore.set(key, entry)
    }
    const resolved = resolvedDetailStore.get(key)
    if (resolved !== undefined) {
      resolvedDetailStore.delete(key)
      resolvedDetailStore.set(key, resolved)
    }
    return entry
  },
  set(key, value) {
    detailMemoStore.delete(key)
    detailMemoStore.set(key, value)
    if (detailMemoStore.size > MAX_MEMOIZED_DETAIL_ENTRIES) {
      const oldestKey = detailMemoStore.keys().next().value
      if (oldestKey !== undefined) {
        detailMemoStore.delete(oldestKey)
        resolvedDetailStore.delete(oldestKey)
      }
    }
  },
  has: (key) => detailMemoStore.has(key),
  delete: (key) => {
    detailMemoStore.delete(key)
    resolvedDetailStore.delete(key)
  },
  clear: () => {
    detailMemoStore.clear()
    resolvedDetailStore.clear()
  },
}

/**
 * 同步窥探内存 LRU 中已解析完成的漫画详情快照（零网络、零 IndexedDB 写入）。
 * 供详情页首帧同步水合悬停预取结果，消除已预取作品进入时的占位闪烁。
 */
export function peekCachedDetail(source: string, sourceId: string): ComicDetail | undefined {
  const key = `${source}/${sourceId}`
  const entry = resolvedDetailStore.get(key)
  if (entry !== undefined) {
    resolvedDetailStore.delete(key)
    resolvedDetailStore.set(key, entry)
    const memo = detailMemoStore.get(key)
    if (memo !== undefined) {
      detailMemoStore.delete(key)
      detailMemoStore.set(key, memo)
    }
  }
  return entry
}

/**
 * 漫画详情内存级 Memoize 缓存（上限 50 条 LRU）。
 * 不将单个调用方的 AbortSignal 绑定至共享的在途请求，避免某次路由切换取消
 * 共享 Promise 后殃及并发复用同一键的新调用方。
 */
export const memoizedDetail = useMemoize(
  (source: string, sourceId: string, options?: RequestOptions): Promise<ComicDetail> => {
    const key = `${source}/${sourceId}`
    const reqOptions: RequestOptions = {}
    if (options?.timeoutMs !== undefined) reqOptions.timeoutMs = options.timeoutMs
    if (options?.priority) reqOptions.priority = options.priority
    const pending = request<CompactComicDetailWire | ComicDetail>(
      `/library/${source}/${sourceId}`,
      undefined,
      reqOptions.timeoutMs !== undefined || reqOptions.priority ? reqOptions : undefined,
    ).then(decodeCompactDetail)
    void pending.then(
      (data) => {
        if (detailMemoStore.get(key) === pending) {
          resolvedDetailStore.delete(key)
          resolvedDetailStore.set(key, data)
        }
      },
      () => {
        if (detailMemoStore.get(key) === pending) {
          detailMemoStore.delete(key)
          resolvedDetailStore.delete(key)
        }
      },
    )
    return pending
  },
  {
    cache: boundedDetailCache,
    getKey: (source: string, sourceId: string, _options?: RequestOptions) =>
      `${source}/${sourceId}`,
  },
)

/**
 * 默认图源列表配置
 */
export const DEFAULT_PROVIDERS: ProviderInfo[] = [
  {
    key: 'jm',
    label: '禁漫天堂',
    short_label: '禁漫',
    id_pattern: '^(?:JM)?\\d{3,10}$',
    example: '523607',
    description: '禁漫天堂 (18comic)',
  },
  {
    key: 'picacg',
    label: '哔咔漫画',
    short_label: '哔咔',
    id_pattern: '^[0-9a-fA-F]{24}$',
    example: '5ebe89bf63918511c2c362a7',
    description: '哔咔漫画 (PicAcg)',
  },
  {
    key: 'local',
    label: '本地自建',
    short_label: '本地',
    id_pattern: '^[\\w\\.\\-]+$',
    example: 'my-album-01',
    description: '本地自建画集',
  },
  {
    key: 'copymanga',
    label: '拷贝漫画',
    short_label: '拷贝',
    id_pattern: '^(?:(?:https?:\\/\\/[^\\/]+)?\\/comic\\/)?([a-zA-Z0-9_\\-]+)',
    example: 'xiangyaochengweiyingzhishilizhe',
    description: '拷贝漫画 (CopyManga)',
  },
]

/**
 * Provider 信息列表内存级 Memoize 缓存
 */
export const memoizedProviders = useMemoize(
  async (options?: RequestOptions): Promise<ProviderInfo[]> => {
    try {
      return await request<ProviderInfo[]>(
        '/providers',
        { signal: options?.signal },
        { priority: 'low', ...options },
      )
    } catch (e) {
      memoizedProviders.clear()
      throw e
    }
  },
)

/**
 * 清除漫画详情内存缓存
 */
export function clearApiDetailCache(source?: string, sourceId?: string): void {
  if (source && sourceId) {
    memoizedDetail.delete(source, sourceId)
  } else {
    memoizedDetail.clear()
  }
}

/**
 * 清除全量客户端内存缓存
 */
export function clearApiCaches(): void {
  clearApiDetailCache()
  memoizedProviders.clear()
}

/**
 * 触发登录成功广播并清空失效缓存
 */
export function notifyAuthSuccess(): void {
  clearApiCaches()
  for (const handler of authSuccessHandlers) {
    Promise.try(handler).catch(() => {})
  }
}
