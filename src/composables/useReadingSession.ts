/**
 * @file useReadingSession.ts
 * @description PWA 独立视口阅读会话跟踪与冷启动恢复组合式函数。
 *
 * 核心职责：
 * 1. 记录读者在阅读器内的活跃会话（作品来源、车号、当前页码、总页数与时间戳）；
 * 2. 区分「读者主动返回书架/详情」与「直接退出/杀后台」——主动离开时失活会话，直接退出时保留活跃态；
 * 3. 独立应用（Standalone PWA）冷启动时检测未完结的活跃会话，提供秒级接续直达与轻量反馈提示。
 */

import { watch } from 'vue'
import { createGlobalState, StorageSerializers, useLocalStorage } from '@vueuse/core'
import { api, onSessionReset } from '@/api/client'
import { ApiError } from '@/api/core/http'
import { isComicSource } from '@/utils/is'
import { normalizeStorageUserKey, useAuth } from '@/composables/useAuth'

export interface ActiveReadingSession {
  userId?: string
  source: string
  sourceId: string
  page: number
  totalPages: number
  updatedAt: number
  /** 是否处于阅读器内部中断（true 表示未通过返回按钮正常离开） */
  active: boolean
}

interface PendingResumeAlignment {
  source: string
  sourceId: string
  userId: string
}

export type ColdStartAlignResult =
  | { status: 'resume'; page: number }
  | { status: 'redirect_home' }
  | { status: 'abort' }

export const SESSION_KEY = 'comic-shelf:active-reading-session:v1'
export const RESUME_ON_LAUNCH_KEY = 'comic-shelf:resume-on-launch:v1'

let pendingResumeAlignment: PendingResumeAlignment | null = null

// 登出、401 或同标签页身份切换时无条件清除端侧在读会话（即便当前路由未挂载 useReadingSession）
onSessionReset(() => {
  pendingResumeAlignment = null
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(SESSION_KEY)
    }
  } catch {
    /* ignore storage errors */
  }
})

/**
 * 归一化用户身份，统一馆长/个人模式缺省标识，并保持多租户/访客通行证严格隔离。
 */
export function normalizeSessionUid(uid?: string | null): string {
  const key = normalizeStorageUserKey(uid)
  return key === 'default' || key === 'curator' ? 'curator' : key
}

/**
 * 阅览室阅读会话管理全局单例组合式函数。
 *
 * 结合当前登录用户的 userId 进行隔离，杜绝跨访客/跨馆长会话污染与私密藏书泄漏；
 * 基于 `createGlobalState` 确保路由守卫与各阅读器 Composable 共享同一响应式状态且无作用域泄漏。
 *
 * @returns 会话状态与恢复动作
 */
export const useReadingSession = createGlobalState(() => {
  const {
    userId,
    authRequired,
    authenticated,
    role,
    reauthenticating,
    isDirectPass,
    directPassComic,
  } = useAuth()
  const session = useLocalStorage<ActiveReadingSession | null>(SESSION_KEY, null, {
    serializer: StorageSerializers.object,
    // 同步落盘：确保 onBeforeUnmount / pagehide 触发的 flushSessionSync 在组件作用域销毁或杀后台前真实写入 localStorage；
    // 关闭 listenToStorageChanges 避免 VueUse update() 在 nextTick(resumeWatch) 前暂停同期连续二次写入（如对齐后紧接失活）。
    flush: 'sync',
    listenToStorageChanges: false,
  })
  const resumeOnLaunch = useLocalStorage<boolean>(RESUME_ON_LAUNCH_KEY, true)

  // 仅在真实发生账号切换（A -> B）或显式登出（A -> ""）时清理端侧会话；
  // 排除冷启动从初态空值水合为已登录身份（"" -> A）的正常初始化时序。
  watch(userId, (newUid, oldUid) => {
    if (oldUid && oldUid !== newUid) {
      clearSession()
    }
  })
  onSessionReset(clearSession)

  const resolveCurrentSessionUid = (): string => {
    const uid = userId.value
    if (role.value === 'guest' && !uid.trim()) {
      return 'guest:anon'
    }
    return normalizeSessionUid(uid)
  }

  /**
   * 记录或更新当前阅读会话。
   *
   * @param data 会话数据载荷
   */
  function recordSession(data: {
    source: string
    sourceId: string
    page: number
    totalPages: number
  }): void {
    if (!data.source || !data.sourceId) return
    const page = Number.isFinite(data.page) ? Math.max(1, Math.floor(data.page)) : 1
    let totalPages =
      Number.isFinite(data.totalPages) && data.totalPages > 0 ? Math.floor(data.totalPages) : 0

    // 若当前上报暂无有效总页数（如离线或弱网首屏 meta.page_count 尚未水合完成），
    // 且已有当前作品的会话缓存，复用已记录的真实总页数兜底，杜绝真空期判定偏差
    if (
      totalPages === 0 &&
      session.value &&
      session.value.source === data.source &&
      session.value.sourceId === data.sourceId &&
      session.value.totalPages > 0
    ) {
      totalPages = session.value.totalPages
    }

    const isCompleted = totalPages > 0 && page >= totalPages
    session.value = {
      userId: resolveCurrentSessionUid(),
      source: data.source,
      sourceId: data.sourceId,
      page,
      totalPages,
      updatedAt: Date.now(),
      active: !isCompleted,
    }
  }

  /**
   * 读者主动返回书架或详情页，失活当前会话（防下次冷启动误恢复）。
   */
  function deactivateSession(): void {
    if (session.value && session.value.active) {
      session.value = {
        ...session.value,
        active: false,
      }
    }
  }

  /**
   * 清空在读会话记录与待校准令牌（如登出或手动重置）。
   */
  function clearSession(): void {
    pendingResumeAlignment = null
    session.value = null
  }

  /**
   * 校验当前身份、沙箱与开关是否允许基于端侧活跃会话发起恢复。
   */
  function getEligibleLocalSession(): ActiveReadingSession | null {
    if (!resumeOnLaunch.value) return null

    // 1. 全局鉴权守卫：若开启了全站认证且当前尚未登录或已失效，严禁向未授权访客恢复任何在读会话
    if (authRequired.value && (!authenticated.value || role.value === 'unauthorized')) {
      return null
    }

    const s = session.value
    if (
      !s ||
      Array.isArray(s) ||
      !s.active ||
      typeof s.source !== 'string' ||
      !isComicSource(s.source) ||
      typeof s.sourceId !== 'string' ||
      !s.sourceId ||
      /[\\/]/.test(s.sourceId) ||
      !Number.isFinite(s.page) ||
      s.page < 1
    ) {
      return null
    }

    // 2. 单本沙箱守卫：若持有单本限定通行证，严禁恢复非该限定本的任何外部会话
    if (isDirectPass.value) {
      if (!directPassComic.value) return null
      if (
        s.source !== directPassComic.value.source ||
        s.sourceId !== directPassComic.value.sourceId
      ) {
        return null
      }
    }

    // 3. 租户/访客隔离：跨账号或访客登录时，禁止恢复前一用户的会话
    const currentUid = resolveCurrentSessionUid()
    const sessionUid = normalizeSessionUid(s.userId)
    if (sessionUid !== currentUid) return null

    return s
  }

  /**
   * 多端进度协同：拉取服务端最新真实进度（600ms 超时兜底），裁决最终页码或完结/清理状态。
   */
  async function alignActiveSession(
    s: ActiveReadingSession,
  ): Promise<{ status: 'resume'; page: number } | { status: 'completed' } | { status: 'invalid' }> {
    const currentUid = resolveCurrentSessionUid()
    const isResumeStillValid = (): boolean => {
      if (authRequired.value && (!authenticated.value || role.value === 'unauthorized')) {
        return false
      }
      const activeUid = resolveCurrentSessionUid()
      return Boolean(
        session.value &&
        session.value.active &&
        activeUid === currentUid &&
        session.value.source === s.source &&
        session.value.sourceId === s.sourceId,
      )
    }

    let resumePage = s.page
    let effectiveTotal = s.totalPages
    let serverUpdatedAtMs = s.updatedAt
    let hasServerAlignment = false

    // 单本直达沙箱（direct:）为纯端侧只读模式，不访问服务端进度端点（避免触发 403 误清本地会话）
    if (!isDirectPass.value && !currentUid.startsWith('direct:')) {
      try {
        const prog = await api.getReadingProgress(s.source, s.sourceId, { timeoutMs: 600 })
        // 防御 TOCTOU：在异步网络等待期间，若账号切换、注销或会话被外部清空/失活，放弃恢复
        if (!isResumeStillValid()) {
          return { status: 'invalid' }
        }
        if (prog && prog.last_page > 0) {
          resumePage = prog.last_page
          if (prog.total_pages > 0) {
            effectiveTotal = prog.total_pages
          }
          serverUpdatedAtMs = prog.updated_at ? prog.updated_at * 1000 : Date.now()
          hasServerAlignment = true
        }
      } catch (err: unknown) {
        // 靶向安全防护：若作品在远端已被删除 (404) 或失去了访问权限 (403 / 非静默续登 401)，清理幽灵会话并停留在书架；
        // 若正在后台静默续登（reauthenticating=true），保留本地会话并避免误触发退回首页，交由阅读器重载承接。
        if (
          err instanceof ApiError &&
          (err.status === 404 ||
            err.status === 403 ||
            (err.status === 401 && !reauthenticating.value))
        ) {
          if (isResumeStillValid()) {
            clearSession()
          }
          return { status: 'invalid' }
        }
        // 离线、超时或普通网络波动时，平滑降级使用端侧 LocalStorage 记录
      }
    }

    // 完整 TOCTOU 复核：即使网络请求超时/异常落入 catch，跳转前仍须确认身份与目标会话未在等待窗口内切换
    if (!isResumeStillValid()) {
      return { status: 'invalid' }
    }

    const latestTotal = session.value!.totalPages || effectiveTotal
    const isCompleted = latestTotal > 0 && resumePage >= latestTotal
    if (hasServerAlignment || isCompleted) {
      // 原子单次写入落盘，避免同期两次更新触发状态覆盖
      session.value = {
        ...s,
        page: resumePage,
        totalPages: latestTotal,
        updatedAt: serverUpdatedAtMs,
        active: !isCompleted,
      }
    }

    if (isCompleted) {
      return { status: 'completed' }
    }

    return { status: 'resume', page: resumePage }
  }

  /**
   * 在路由进入首页 `/` 前同步判定冷启动恢复目标。
   * 命中合法未完结会话时直接返回目标阅读器路径并登记一次性跨端校准令牌，彻底消除首页空态闪烁。
   */
  function resolveColdStartResumeTarget(): string | null {
    const s = getEligibleLocalSession()
    if (!s) return null
    const safePage = Math.max(1, Math.floor(s.page))
    if (s.totalPages > 0 && safePage >= s.totalPages) {
      deactivateSession()
      return null
    }
    pendingResumeAlignment = {
      source: s.source,
      sourceId: s.sourceId,
      userId: resolveCurrentSessionUid(),
    }
    return `/comic/${encodeURIComponent(s.source)}/${encodeURIComponent(s.sourceId)}/read/${safePage}`
  }

  function isPendingMatch(
    pending: PendingResumeAlignment | null,
    targetSource: string,
    targetSourceId: string,
  ): pending is PendingResumeAlignment {
    if (!pending) return false
    return (
      pending.source === targetSource &&
      pending.sourceId === targetSourceId &&
      pending.userId === resolveCurrentSessionUid()
    )
  }

  /**
   * 只读探测是否存在匹配当前作品与身份的待校准冷启动令牌（不消费令牌）。
   */
  function hasPendingResumeAlignment(targetSource: string, targetSourceId: string): boolean {
    return isPendingMatch(pendingResumeAlignment, targetSource, targetSourceId)
  }

  /**
   * 消费一次性冷启动校准令牌并在阅读器加载期间并发完成多端进度对齐。
   * 非冷启动恢复入口或令牌不匹配时返回 `null` 并即时销毁陈旧令牌。
   */
  function consumePendingResumeAlignment(
    targetSource: string,
    targetSourceId: string,
  ): Promise<ColdStartAlignResult> | null {
    const pending = pendingResumeAlignment
    if (!pending) return null
    pendingResumeAlignment = null
    if (!isPendingMatch(pending, targetSource, targetSourceId)) {
      return null
    }

    const shouldAbort = (): boolean =>
      reauthenticating.value ||
      (authRequired.value && (!authenticated.value || role.value === 'unauthorized'))

    return (async (): Promise<ColdStartAlignResult> => {
      if (shouldAbort()) {
        return { status: 'abort' }
      }

      const s = getEligibleLocalSession()
      if (!s || s.source !== targetSource || s.sourceId !== targetSourceId) {
        return shouldAbort() ? { status: 'abort' } : { status: 'redirect_home' }
      }

      const aligned = await alignActiveSession(s)
      if (aligned.status === 'resume') {
        return aligned
      }
      return shouldAbort() ? { status: 'abort' } : { status: 'redirect_home' }
    })()
  }

  return {
    session,
    resumeOnLaunch,
    recordSession,
    deactivateSession,
    clearSession,
    resolveColdStartResumeTarget,
    hasPendingResumeAlignment,
    consumePendingResumeAlignment,
  }
})
