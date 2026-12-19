import { createRouter, createWebHistory } from 'vue-router'
import { nextTick } from 'vue'
import { useCoverTransition } from '@/composables/useCoverTransition'
import { prefersReducedMotion } from '@/utils/is'

import { useShelfState } from '@/composables/useShelfState'
import { useAuth } from '@/composables/useAuth'
import { useReadingSession } from '@/composables/useReadingSession'
import { isChunkLoadError, recoverFromChunkError } from '@/utils/chunkRecovery'

declare module 'vue-router' {
  interface RouteMeta {
    /** 浏览器标签页标题（路由提交后拼接站点名写入 `document.title`） */
    title?: string
    /** 视图过渡层级：目标 rank ≥ 来源 rank 时正向过渡，否则反向过渡 */
    rank?: number
  }
}

const VIEW_TRANSITION_GUARD_TIMEOUT_MS = 350
const VIEW_TRANSITION_COMMIT_TIMEOUT_MS = 200
const COVER_TRANSITION_CLEANUP_DELAY_MS = 400

let hasPreScrolled = false
let isPopStateNavigation = false
/** 等待下一次 `beforeEach` 消费的 popstate 来源标记，避免失败导航的残留状态跨导航泄漏 */
let pendingPopState = false
/** 每次导航尝试唯一令牌：旧 View Transition 的迟到回调不得污染新导航状态 */
let navigationToken = 0
interface PendingNavigationCommit {
  resolve: () => void
  timer: ReturnType<typeof setTimeout>
}
let pendingNavigationCommit: PendingNavigationCommit | null = null
let coverCleanupTimer: ReturnType<typeof setTimeout> | null = null

function flushPendingNavigationCommit(): void {
  const pending = pendingNavigationCommit
  if (!pending) return
  pendingNavigationCommit = null
  clearTimeout(pending.timer)
  pending.resolve()
}

const POPSTATE_LISTENER_KEY = Symbol.for('comic-shelf:router-popstate-listener')

if (typeof window !== 'undefined') {
  const registry = window as unknown as Window & { [key: symbol]: (() => void) | undefined }
  const previous = registry[POPSTATE_LISTENER_KEY]
  if (previous) {
    window.removeEventListener('popstate', previous)
  }
  const handlePopState = () => {
    pendingPopState = true
  }
  window.addEventListener('popstate', handlePopState)
  registry[POPSTATE_LISTENER_KEY] = handlePopState
  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      window.removeEventListener('popstate', handlePopState)
      if (registry[POPSTATE_LISTENER_KEY] === handlePopState) {
        delete registry[POPSTATE_LISTENER_KEY]
      }
    })
  }
}

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      name: 'library',
      component: () => import('@/views/LibraryView.vue'),
      meta: { title: '书库', rank: 1 },
    },
    {
      path: '/comic/:source/:sourceId',
      name: 'comic-detail',
      component: () => import('@/views/ComicDetailView.vue'),
      meta: { title: '本子详情', rank: 2 },
    },
    {
      path: '/create',
      name: 'create-comic',
      component: () => import('@/views/CreateComicView.vue'),
      meta: { title: '自建图集工坊', rank: 2 },
    },
    {
      path: '/discovery',
      name: 'discovery',
      component: () => import('@/views/DiscoveryView.vue'),
      meta: { title: '官方发现与排行', rank: 1 },
    },
    {
      path: '/comic/:source/:sourceId/read/:page?',
      name: 'reader',
      component: () => import('@/views/ReaderView.vue'),
      meta: { title: '阅读', rank: 4 },
    },
    {
      path: '/comic/:source/:sourceId/chapter/:chapterId',
      name: 'comic-chapter',
      component: () => import('@/views/ChapterView.vue'),
      meta: { title: '章节', rank: 3 },
    },
    {
      path: '/:pathMatch(.*)*',
      redirect: '/',
    },
  ],
  scrollBehavior(to, from, savedPosition) {
    // 若返回书架页面，优先还原书架全景上下文记忆中的滚动坐标（Shelf Context Memory）
    if (to.name === 'library') {
      const { shelfScrollY } = useShelfState()
      if (shelfScrollY.value > 0) {
        return { top: shelfScrollY.value, behavior: 'instant' }
      }
    }
    if (savedPosition) {
      return savedPosition
    }
    // 同页面仅 query 或 hash 变更（如书架分类胶囊、筛选或排序切换），保持视口坐标，禁止粗暴滚顶
    if (to.path === from.path) {
      return false
    }
    // 若前进推进已在 View Transition 捕获缝隙中瞬时归零，直接放行，0 几何属性读取与 0 强排
    if (hasPreScrolled) {
      hasPreScrolled = false
      return false
    }
    return { top: 0 }
  },
})

router.beforeEach(async (to, from) => {
  navigationToken += 1
  flushPendingNavigationCommit()
  hasPreScrolled = false
  isPopStateNavigation = pendingPopState
  pendingPopState = false

  // 首屏导航必须先等待真实鉴权状态落定，避免冷启动带 token / 旧身份时绕过单本沙箱与恢复门禁
  const { ensureAuthReady, isDirectPass, directPassComic, logout } = useAuth()
  await ensureAuthReady()

  if (to.name === 'reader' && typeof window !== 'undefined') {
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
  // 仅在真正冷启动直达无参根路径 `/` 时同步拦截并直切上次活跃阅读会话，彻底消除首页空态闪烁；
  // 站内导航（from.matched.length > 0）或带查询参数的 Deep-Link 绝不劫持。
  if (from.matched.length === 0 && to.path === '/' && Object.keys(to.query).length === 0) {
    const resumeTarget = useReadingSession().resolveColdStartResumeTarget()
    if (resumeTarget) {
      return resumeTarget
    }
  }
  if (isDirectPass.value) {
    if (!directPassComic.value) {
      // 畸形直达身份：先完成登出清理（吞掉网络失败，logout 的 finally 仍会复位本地身份），
      // 避免未捕获 rejection；目标已是 `/` 时放行，防止相同地址无限重定向。
      try {
        await logout()
      } catch {
        /* logout 本地状态已在 finally 中复位 */
      }
      return to.path === '/' ? true : '/'
    }
    const { source, sourceId } = directPassComic.value
    // 单本沙箱模式：严格锁定读者仅能访问本作（详情、阅读器、章节子路由）
    const isTargetComic =
      (to.name === 'comic-detail' || to.name === 'reader' || to.name === 'comic-chapter') &&
      to.params.source === source &&
      to.params.sourceId === sourceId
    if (!isTargetComic) {
      return { name: 'comic-detail', params: { source, sourceId } }
    }
  }
})

router.beforeResolve(async (to, from) => {
  if (typeof document === 'undefined' || !document.startViewTransition) return true
  // 冷启动首屏直达非根路由时跳过 View Transition，避免 START_LOCATION 触发 200~350ms 护栏卡顿
  if (from.matched.length === 0) return true
  if (to.path === from.path) return true

  // 同在阅读器内部翻页 / 章节切换 / 滚动切换页码，不触发全屏路由视图过渡（避免快速翻页中断碰撞）
  if (to.name === 'reader' && from.name === 'reader') {
    return true
  }

  // 同本作品的章节子路由内部切话，免去全屏 View Transition 快照阻塞，保证连续切话与快捷键瞬时响应
  if (
    to.name === 'comic-chapter' &&
    from.name === 'comic-chapter' &&
    to.params.source === from.params.source &&
    to.params.sourceId === from.params.sourceId
  ) {
    return true
  }

  if (prefersReducedMotion()) {
    return true
  }

  const fromRank = Number(from.meta?.rank ?? 1)
  const toRank = Number(to.meta?.rank ?? 1)
  const direction = toRank >= fromRank ? 'forward' : 'backward'
  const token = navigationToken

  // 若上一次过渡尚在等待导航提交，先立即放行避免并发点击卡死
  flushPendingNavigationCommit()

  const { promise, resolve } = Promise.withResolvers<void>()
  let resolved = false
  const safeResolve = () => {
    if (!resolved) {
      resolved = true
      resolve()
    }
  }

  // 严格超时保护（Zero-Deadlock Guard）：
  // 在 WebKit / iPadOS 等环境下，当视图快照阻塞或过渡被抢占时，350ms 严格超时放行路由，彻底杜绝路由卡死
  const timeoutId = setTimeout(safeResolve, VIEW_TRANSITION_GUARD_TIMEOUT_MS)

  let updateExecuted = false
  const performUpdate = async () => {
    // 若 350ms 护栏超时或过渡被抢占已先放行路由（resolved=true），afterEach 早已触发；
    // 立即退出，避免补设 hasPreScrolled 泄漏至下一次导航或空等 200ms 超时。
    if (updateExecuted || resolved) return
    updateExecuted = true
    clearTimeout(timeoutId)

    // 导航已被更新的一次取代：立即释放旧守卫 Promise 并退出，避免污染新导航的提交槽与滚动标记
    if (token !== navigationToken) {
      safeResolve()
      return
    }

    // 捕获间隙瞬时重置（In-Flight Pre-Capture Scroll）：
    // 当旧视图快照已由浏览器离屏捕获（被 GPU 冻结在屏幕上）、新视图尚未挂载时，
    // 前进推进瞬时将视口归零：
    // 1. 旧页面冻结快照遮挡住视口变动，读者视觉无跳动；
    // 2. 新视图直接挂载在 (0, 0)，View Transition 截取 ::view-transition-new(root) 处于真实顶端；
    // 3. 彻底根除 Vue Router 在微任务中调用 scrollToPosition 强排新视图（消除 134~209ms 阻塞）。
    if (direction === 'forward' && !isPopStateNavigation) {
      hasPreScrolled = true
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'instant' })
      }
    }
    // 等到 Vue Router 真正提交新路由（afterEach 触发，currentRoute.value 已更新）后再 nextTick 截帧，
    // 避免 safeResolve 后直接 nextTick 抢跑 5~6 个微任务而截到旧视图或半成品 DOM。
    const commit = Promise.withResolvers<void>()
    // 覆盖前先释放上一次可能挂起的提交等待并清理旧 timer
    flushPendingNavigationCommit()
    pendingNavigationCommit = {
      resolve: commit.resolve,
      timer: setTimeout(flushPendingNavigationCommit, VIEW_TRANSITION_COMMIT_TIMEOUT_MS),
    }
    safeResolve()
    await commit.promise
    await nextTick()
  }

  try {
    const transition = document.startViewTransition({
      update: performUpdate,
      types: [direction],
    })

    transition?.ready?.catch(() => {})
    void transition?.updateCallbackDone?.finally(performUpdate).catch(() => {})
    void transition?.finished?.finally(safeResolve).catch(() => {})
  } catch {
    void performUpdate()
  }

  return promise
})

const { clearActiveCover } = useCoverTransition()

router.afterEach((to, _from, failure) => {
  // 取消/重复/中止导航同样会触发 afterEach，必须忽略，避免覆盖新导航标题或提前放行提交等待
  if (failure) return

  // 通知 View Transition update 回调：新路由已正式提交，可进入 nextTick 等待新视图 DOM 挂载
  flushPendingNavigationCommit()
  // 确保单次推进生命周期结束后重置标记，杜绝状态跨路由泄露
  hasPreScrolled = false
  isPopStateNavigation = false

  const title = typeof to.meta.title === 'string' ? to.meta.title : ''
  document.title = title ? `${title} · 纸间` : '纸间 · Paper Room'

  // 在单次过渡完成后清理共享封面标记（连续快速导航时取消前一次定时器避免提前清空新封面）
  if (coverCleanupTimer !== null) {
    clearTimeout(coverCleanupTimer)
  }
  coverCleanupTimer = setTimeout(() => {
    coverCleanupTimer = null
    clearActiveCover()
  }, COVER_TRANSITION_CLEANUP_DELAY_MS)
})

router.onError((err) => {
  navigationToken += 1
  flushPendingNavigationCommit()
  hasPreScrolled = false
  isPopStateNavigation = false
  if (isChunkLoadError(err)) {
    recoverFromChunkError()
  }
})

export default router
