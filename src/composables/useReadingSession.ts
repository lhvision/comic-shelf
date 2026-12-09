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
import { StorageSerializers, tryOnScopeDispose, useLocalStorage } from '@vueuse/core'
import type { Router } from 'vue-router'
import { api, onSessionReset } from '@/api/client'
import { ApiError } from '@/api/core/http'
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

export const SESSION_KEY = 'comic-shelf:active-reading-session:v1'
export const RESUME_ON_LAUNCH_KEY = 'comic-shelf:resume-on-launch:v1'

// 登出、401 或同标签页身份切换时无条件清除端侧在读会话（即便当前路由未挂载 useReadingSession）
onSessionReset(() => {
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
 * 阅览室阅读会话管理组合式函数。
 *
 * 结合当前登录用户的 userId 进行隔离，杜绝跨访客/跨馆长会话污染与私密藏书泄漏。
 *
 * @returns 会话状态与恢复动作
 */
export function useReadingSession() {
  const { userId, authRequired, authenticated, role, isDirectPass, directPassComic } = useAuth()
  const session = useLocalStorage<ActiveReadingSession | null>(SESSION_KEY, null, {
    serializer: StorageSerializers.object,
    // 同步落盘：确保 onBeforeUnmount / pagehide 触发的 flushSessionSync 在组件作用域销毁或杀后台前真实写入 localStorage
    flush: 'sync',
  })
  const resumeOnLaunch = useLocalStorage<boolean>(RESUME_ON_LAUNCH_KEY, true)

  // 仅在真实发生账号切换（A -> B）或显式登出（A -> ""）时清理端侧会话；
  // 排除冷启动从初态空值水合为已登录身份（"" -> A）的正常初始化时序。
  watch(userId, (newUid, oldUid) => {
    if (oldUid && oldUid !== newUid) {
      clearSession()
    }
  })
  const stopSessionReset = onSessionReset(clearSession)
  tryOnScopeDispose(stopSessionReset)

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
      userId: normalizeSessionUid(userId.value),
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
    if (session.value) {
      session.value = {
        ...session.value,
        active: false,
      }
    }
  }

  /**
   * 清空在读会话记录（如登出或手动重置）。
   */
  function clearSession(): void {
    session.value = null
  }

  /**
   * 尝试在冷启动时恢复在读会话。
   *
   * 结合多端协同进度对齐：优先拉取服务端最新阅读进度（带 600ms 超时防阻塞），
   * 消除跨设备直接退出时本地 LocalStorage 残留陈旧页码的问题；若已在其他设备读完则自然完结。
   * 离线、超时或网络异常时平滑降级使用端侧 LocalStorage 记录。
   *
   * @param router 路由实例
   * @param showToast 可选的消息提示回调
   * @returns 是否成功触发了恢复导航
   */
  async function tryResumeSession(
    router: Router,
    showToast?: (message: string, tone?: 'info' | 'error' | 'success') => void | number,
  ): Promise<boolean> {
    if (!resumeOnLaunch.value) return false

    // 1. 全局鉴权守卫：若开启了全站认证且当前尚未登录或已失效，严禁向未授权访客恢复任何在读会话
    if (authRequired.value && (!authenticated.value || role.value === 'unauthorized')) return false

    const s = session.value
    if (!s || !s.active) return false
    if (!s.source || !s.sourceId) return false

    // 2. 单本沙箱守卫：若持有单本限定通行证，严禁恢复非该限定本的任何外部会话
    if (isDirectPass.value) {
      if (!directPassComic.value) return false
      if (
        s.source !== directPassComic.value.source ||
        s.sourceId !== directPassComic.value.sourceId
      ) {
        return false
      }
    }

    // 3. 租户/访客隔离：跨账号或访客登录时，禁止恢复前一用户的会话
    const currentUid = normalizeSessionUid(userId.value)
    const sessionUid = normalizeSessionUid(s.userId)
    if (sessionUid !== currentUid) return false

    // 4. 多端进度协同：尝试拉取服务端最新真实进度（带 600ms 超时），消除跨设备阅读的页码差
    const isResumeStillValid = (): boolean => {
      if (authRequired.value && (!authenticated.value || role.value === 'unauthorized')) {
        return false
      }
      const activeUid = normalizeSessionUid(userId.value)
      return Boolean(
        session.value &&
        session.value.active &&
        activeUid === currentUid &&
        session.value.source === s.source &&
        session.value.sourceId === s.sourceId,
      )
    }

    let resumePage = s.page
    // 单本直达沙箱（direct:）为纯端侧只读模式，不访问服务端进度端点（避免触发 403 误清本地会话）
    if (!isDirectPass.value && !currentUid.startsWith('direct:')) {
      try {
        const prog = await api.getReadingProgress(s.source, s.sourceId, { timeoutMs: 600 })
        // 防御 TOCTOU：在异步网络等待期间，若账号切换、注销或会话被外部清空/失活，放弃恢复
        if (!isResumeStillValid()) {
          return false
        }
        if (prog && prog.last_page > 0) {
          resumePage = prog.last_page
          const total = prog.total_pages || s.totalPages
          // 对齐端侧会话缓存与时间戳
          session.value = {
            ...s,
            page: resumePage,
            totalPages: total > 0 ? total : s.totalPages,
            updatedAt: prog.updated_at ? prog.updated_at * 1000 : Date.now(),
          }
        }
      } catch (err: unknown) {
        // 靶向安全防护：若作品在远端已被删除 (404) 或失去了访问权限 (401/403)，彻底清理幽灵会话并停留在书架
        if (
          err instanceof ApiError &&
          (err.status === 404 || err.status === 401 || err.status === 403)
        ) {
          if (isResumeStillValid()) {
            clearSession()
          }
          return false
        }
        // 离线、超时或普通网络波动时，平滑降级使用端侧 LocalStorage 记录
      }
    }

    // 完整 TOCTOU 复核：即使网络请求超时/异常落入 catch，跳转前仍须确认身份与目标会话未在等待窗口内切换
    if (!isResumeStillValid()) {
      return false
    }

    const effectiveTotal = session.value!.totalPages || s.totalPages
    if (effectiveTotal > 0 && resumePage >= effectiveTotal) {
      deactivateSession()
      return false
    }

    const targetUrl = `/comic/${encodeURIComponent(s.source)}/${encodeURIComponent(s.sourceId)}/read/${resumePage}`
    void router.replace(targetUrl)
    showToast?.(`已为您恢复上次在读：第 ${resumePage} 页`, 'info')
    return true
  }

  return {
    session,
    resumeOnLaunch,
    recordSession,
    deactivateSession,
    clearSession,
    tryResumeSession,
  }
}
