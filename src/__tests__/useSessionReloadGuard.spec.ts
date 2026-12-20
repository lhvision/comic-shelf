import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { effectScope, ref } from 'vue'
import { notifyAuthSuccess, notifySessionReset } from '@/api/core/http'
import { useAuth } from '@/composables/useAuth'
import { useSessionReloadGuard } from '@/composables/useSessionReloadGuard'

describe('useSessionReloadGuard', () => {
  beforeEach(() => {
    const { authRequired, authenticated, role, userId, reauthenticating } = useAuth()
    authRequired.value = true
    authenticated.value = true
    role.value = 'guest'
    userId.value = 'guest-1'
    reauthenticating.value = false
  })

  it('maintains loading during same-identity silent reauth and reloads on auth success', () => {
    const { reauthenticating } = useAuth()
    const loading = ref(false)
    const onReset = vi.fn<() => void>()
    const onReload = vi.fn<() => void>()
    const scope = effectScope()

    try {
      const guard = scope.run(() =>
        useSessionReloadGuard({
          loading,
          onSessionReset: onReset,
          onReload,
        }),
      )!

      const { controller, epoch } = guard.beginRequest()
      expect(guard.isCurrent(controller, epoch)).toBe(true)

      // 1. 401 链路：先广播 onSessionReset，再置 reauthenticating = true
      notifySessionReset()
      expect(onReset).toHaveBeenCalledTimes(1)
      expect(controller.signal.aborted).toBe(true)
      expect(guard.isCurrent(controller, epoch)).toBe(false)

      reauthenticating.value = true
      expect(loading.value).toBe(true)

      // 2. 同身份续登成功：原地触发重载
      reauthenticating.value = false
      notifyAuthSuccess()
      expect(onReload).toHaveBeenCalledTimes(1)
    } finally {
      scope.stop()
    }
  })

  it('clears loading when silent reauth fails or resolves to a different identity', () => {
    const { reauthenticating, userId } = useAuth()
    const loading = ref(false)
    const onReload = vi.fn<() => void>()
    const scope = effectScope()

    try {
      const guard = scope.run(() =>
        useSessionReloadGuard({
          loading,
          onSessionReset: () => {},
          onReload,
        }),
      )!

      guard.enterReauthReload()
      expect(loading.value).toBe(true)

      // 异身份登录成功：不原地重载，收起 loading
      userId.value = 'guest-2'
      reauthenticating.value = false
      notifyAuthSuccess()
      expect(onReload).not.toHaveBeenCalled()
      expect(loading.value).toBe(false)
    } finally {
      scope.stop()
    }
  })

  it('aborts in-flight requests and unsubscribes global hooks when effectScope disposes', () => {
    const loading = ref(false)
    const onReset = vi.fn<() => void>()
    const onReload = vi.fn<() => void>()
    const scope = effectScope()

    const guard = scope.run(() =>
      useSessionReloadGuard({
        loading,
        onSessionReset: onReset,
        onReload,
      }),
    )!

    const { controller } = guard.beginRequest()
    scope.stop()

    expect(controller.signal.aborted).toBe(true)
    notifySessionReset()
    notifyAuthSuccess()
    expect(onReset).not.toHaveBeenCalled()
    expect(onReload).not.toHaveBeenCalled()
  })
})
