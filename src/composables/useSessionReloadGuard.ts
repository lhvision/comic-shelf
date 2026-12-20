/**
 * @file useSessionReloadGuard.ts
 * @description 会话重置与瞬时 401 静默续登重载守卫 Composable。
 *
 * 统一托管资源加载场景下的会话级竞态状态机：
 * 1. 会话重置（`onSessionReset`）：递增会话纪元（`sessionEpoch`）使在途请求失效、中止当前
 *    `AbortController`、通知调用方清空资源数据，并按当前鉴权态重算 `loading`；
 * 2. 瞬时 401 静默续登：记录待重载标记（`pendingReauthReload`），同步监听
 *    `[reauthenticating, authenticated]` 变化（`flush: 'sync'`）以在续登期间维持 `loading=true`，
 *    续登失败或退回未登录时在无活跃请求的前提下收起 `loading`；
 * 3. 同身份续登成功（`onAuthSuccess`）：若归一化会话身份未变，则原地调用调用方重载回调；
 *    异身份或未登录时复位待重载标记并收尾 `loading`；
 * 4. 组件卸载时自动退订全局事件并中止在途请求。
 */

import { watch, type Ref } from 'vue'
import { tryOnScopeDispose } from '@vueuse/core'
import { onAuthSuccess, onSessionReset } from '@/api/client'
import { normalizeSessionIdentity, useAuth } from '@/composables/useAuth'

/**
 * `useSessionReloadGuard` 初始化依赖项契约
 */
export interface UseSessionReloadGuardOptions {
  /** 调用方加载态 Ref，由守卫在会话重置/续登期间统一维护 */
  loading: Ref<boolean>
  /** 会话重置时清空调用方专属状态（在 `loading` 重算前同步执行） */
  onSessionReset: () => void
  /** 同身份瞬时 401 续登成功后原地重载当前资源的回调 */
  onReload: () => void | Promise<void>
}

/**
 * `useSessionReloadGuard` 返回值契约
 */
export interface UseSessionReloadGuardReturn {
  /**
   * 开始新一轮请求：清除待续登重载标记、中止上一轮在途请求，并返回新控制器与当前会话纪元
   * @returns 本次请求的 `AbortController` 与会话纪元快照
   */
  beginRequest: () => { controller: AbortController; epoch: number }
  /**
   * 判断请求是否仍属当前有效会话（未被中止且会话纪元未推进）
   * @param controller 请求控制器
   * @param epoch 发起请求时的会话纪元快照
   */
  isCurrent: (controller: AbortController, epoch: number) => boolean
  /**
   * 释放当前在途请求引用
   * @param controller 请求控制器
   * @returns 该控制器是否为当前活跃请求（调用方据此决定是否执行收尾）
   */
  releaseRequest: (controller: AbortController) => boolean
  /**
   * 若请求纪元未过期且未处于续登等待，则收起 `loading`
   * @param epoch 发起请求时的会话纪元快照
   */
  settleLoading: (epoch: number) => void
  /**
   * 进入瞬时 401 静默续登等待态：置位待重载标记并维持 `loading=true`
   */
  enterReauthReload: () => void
}

/**
 * 会话重置 / 瞬时 401 静默续登重载守卫 Hook
 * @param options 加载态、会话重置清理与同身份重载回调
 * @returns 请求生命周期与会话续登控制接口
 */
export function useSessionReloadGuard(
  options: UseSessionReloadGuardOptions,
): UseSessionReloadGuardReturn {
  const { loading, onSessionReset: handleSessionReset, onReload: handleReload } = options
  const { userId, authenticated, role, reauthenticating } = useAuth()
  const initialIdentity = normalizeSessionIdentity(authenticated.value, role.value, userId.value)

  let activeController: AbortController | null = null
  let sessionEpoch = 0
  let pendingReauthReload = false

  const stopSessionReset = onSessionReset(() => {
    sessionEpoch += 1
    pendingReauthReload = true
    if (activeController) {
      activeController.abort()
      activeController = null
    }
    handleSessionReset()
    loading.value = Boolean(reauthenticating.value && authenticated.value)
  })

  // 真实 401 链路中 http.ts 先广播 onSessionReset 再触发 onUnauthorized 置 reauthenticating=true；
  // 同步响应续登态变化：续登期间维持 loading=true 消除空白闪烁，续登失败或退回未登录时归零 loading=false
  watch(
    [reauthenticating, authenticated],
    ([isReauthing, isAuthed]) => {
      if (!pendingReauthReload) return
      if (isReauthing && isAuthed) {
        loading.value = true
      } else if (!activeController) {
        loading.value = false
      }
    },
    { flush: 'sync' },
  )

  // 瞬时 401 静默续登回同一身份时原地重载，避免调用方永久白屏；异身份由 App :key 重建
  const stopAuthSuccess = onAuthSuccess(() => {
    if (!pendingReauthReload) return
    if (
      authenticated.value &&
      normalizeSessionIdentity(authenticated.value, role.value, userId.value) === initialIdentity
    ) {
      pendingReauthReload = false
      void handleReload()
    } else {
      pendingReauthReload = false
      if (!activeController) {
        loading.value = false
      }
    }
  })

  function beginRequest(): { controller: AbortController; epoch: number } {
    const epoch = sessionEpoch
    pendingReauthReload = false
    if (activeController) {
      activeController.abort()
    }
    const controller = new AbortController()
    activeController = controller
    return { controller, epoch }
  }

  function isCurrent(controller: AbortController, epoch: number): boolean {
    return !controller.signal.aborted && epoch === sessionEpoch
  }

  function releaseRequest(controller: AbortController): boolean {
    if (activeController !== controller) return false
    activeController = null
    return true
  }

  function settleLoading(epoch: number): void {
    if (epoch === sessionEpoch && !pendingReauthReload) {
      loading.value = false
    }
  }

  function enterReauthReload(): void {
    pendingReauthReload = true
    loading.value = true
  }

  tryOnScopeDispose(() => {
    stopSessionReset()
    stopAuthSuccess()
    pendingReauthReload = false
    if (activeController) {
      activeController.abort()
      activeController = null
    }
  })

  return {
    beginRequest,
    isCurrent,
    releaseRequest,
    settleLoading,
    enterReauthReload,
  }
}
