import { computed, ref } from 'vue'
import { useEventListener, useLocalStorage, StorageSerializers } from '@vueuse/core'
import {
  api,
  ApiError,
  getStoredToken,
  notifyAuthSuccess,
  notifySessionReset,
  notifyUnauthorized,
  onUnauthorized,
  purgeCoverRuntimeCache,
  setStoredToken,
} from '@/api/client'
import {
  GUEST_PIN_PATTERN,
  MAX_GUEST_NICKNAME_LENGTH,
  MAX_GUEST_PIN_LENGTH,
  MIN_GUEST_PIN_LENGTH,
} from '@/api/modules/auth'
import { useToast } from '@/composables/useToast'
import { purgeUserOfflineMetadata } from '@/utils/offlineDb'
import type { LoginResult } from '@/types'

const AUTH_PROFILE_STORAGE_KEY = 'comic-shelf:last-auth-profile'
const GUEST_PIN_REGEX = new RegExp(`^${GUEST_PIN_PATTERN}$`)

export interface StoredAuthProfile {
  authRequired: boolean
  authenticated: boolean
  role: 'admin' | 'guest' | 'unauthorized'
  username: string
  userId: string
}

let isWritingStoredAuthProfile = false

const storedAuthProfile = useLocalStorage<StoredAuthProfile | null>(
  AUTH_PROFILE_STORAGE_KEY,
  null,
  {
    serializer: StorageSerializers.object,
    flush: 'sync',
  },
)

export function getStoredAuthProfile(): StoredAuthProfile | null {
  return storedAuthProfile.value
}

export function setStoredAuthProfile(profile: StoredAuthProfile | null): void {
  isWritingStoredAuthProfile = true
  try {
    storedAuthProfile.value = profile
  } finally {
    isWritingStoredAuthProfile = false
  }
}

const initialProfile = getStoredAuthProfile()

/**
 * 仅常规持证访客（非 `admin` 馆长、非 `direct:` 单本直达）允许在 `localStorage` 保留漫游 `pass_token`
 */
function isRoamableGuestSession(currentRole: string, currentUserId: string): boolean {
  return currentRole === 'guest' && !currentUserId.startsWith('direct:')
}

/**
 * 主动清理历史遗留的 `cs_curator_*` 或非普通访客（馆长 / 单本直达）本地存储口令
 */
export function purgeLegacyNonGuestToken(
  profile: StoredAuthProfile | null = getStoredAuthProfile(),
): void {
  const stored = getStoredToken()
  if (!stored) return
  if (
    stored.startsWith('cs_curator_') ||
    (profile !== null &&
      profile.role !== 'unauthorized' &&
      !isRoamableGuestSession(profile.role, profile.userId || ''))
  ) {
    setStoredToken('')
  }
}

purgeLegacyNonGuestToken(initialProfile)

const authRequired = ref(initialProfile?.authRequired ?? false)
const authenticated = ref(initialProfile?.authenticated ?? true)
const role = ref<'admin' | 'guest' | 'unauthorized'>(initialProfile?.role ?? 'admin')
const username = ref(initialProfile?.username ?? '')
const userId = ref(initialProfile?.userId ?? '')
const checking = ref(false)
const submitting = ref(false)
const reauthenticating = ref(false)
const errorMessage = ref('')
const requiresClaim = ref(false)
const requiresPin = ref(false)
const pendingToken = ref('')

/** 首次鉴权就绪 Promise（供路由守卫等启动流程复用，避免并发重复请求 `/api/auth/status`） */
let authReadyPromise: Promise<boolean> | null = null

/** 重置首次鉴权就绪 Promise（仅供测试隔离或显式重放启动鉴权流程使用）。 */
export function resetAuthReadyState(): void {
  authReadyPromise = null
}

/**
 * 归一化端侧持久化（LocalStorage / IndexedDB）使用的用户隔离键。
 * 统一裁剪空白并将空值收敛为 `fallback`（默认 `'default'`），消除各模块手写不一致的空值回退。
 */
export function normalizeStorageUserKey(
  targetUserId?: string | null,
  fallback = 'default',
): string {
  const trimmed = (targetUserId ?? '').trim()
  return trimmed || fallback
}

/**
 * 归一化当前会话身份指纹，用于识别跨角色/跨账号切换并驱动 App 壳层重建与单例状态清理。
 * 缺省冷启动（`role === 'admin' && userId === ''`）与显式馆长（`admin:curator`）归一化为同一键，
 * 避免首次访问在 `checkStatus()` 返回后无故重挂载主视图。
 */
export function normalizeSessionIdentity(
  authed: boolean,
  currentRole: 'admin' | 'guest' | 'unauthorized',
  currentUserId: string,
): string {
  if (!authed) return 'unauthorized'
  const trimmed = currentUserId.trim()
  if (trimmed) return `${currentRole}:${trimmed}`
  return currentRole === 'admin' ? 'admin:curator' : `${currentRole}:anon`
}

function persistCurrentProfile(): void {
  setStoredAuthProfile({
    authRequired: authRequired.value,
    authenticated: authenticated.value,
    role: role.value,
    username: username.value,
    userId: userId.value,
  })
}

function isCredentialRejectedError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.status === 401 || err.status === 403
  }
  if (err instanceof Error) {
    return (
      err.message.includes('口令错误') ||
      err.message.includes('口令无效') ||
      err.message.includes('已停用') ||
      err.message.includes('已失效') ||
      err.message.includes('已过期')
    )
  }
  return false
}

async function applyAuthenticatedSession(
  res: LoginResult,
  options: {
    fallbackRole: 'admin' | 'guest'
    guestFallbackName?: string
  },
): Promise<void> {
  const prevIdentity = normalizeSessionIdentity(authenticated.value, role.value, userId.value)
  const nextRole = res.role || options.fallbackRole
  const nextUserId = res.user_id || ''
  const nextIdentity = normalizeSessionIdentity(true, nextRole, nextUserId)
  const switchedIdentity = prevIdentity !== 'unauthorized' && prevIdentity !== nextIdentity
  const enteringDirectPass = nextUserId.startsWith('direct:')

  // 身份切换时先触发全局会话清理并等待封面缓存清空，再写入新身份并同步水合新用户偏好
  if (switchedIdentity) {
    notifySessionReset()
    await purgeCoverRuntimeCache()
  } else if (enteringDirectPass) {
    // 即使从冷启动/未登录态直入单本沙箱，也必须主动清空可能遗留的前会话封面缓存
    await purgeCoverRuntimeCache()
  }

  // 馆长与单本直达完全依托 HttpOnly Cookie，绝不落盘 localStorage；仅常规持证访客保留 pass_token 供跨端漫游链接复制
  const nextStoredToken = isRoamableGuestSession(nextRole, nextUserId)
    ? (res.token || '').trim()
    : ''
  setStoredToken(nextStoredToken)
  authenticated.value = true
  role.value = nextRole
  const guestName = options.guestFallbackName ?? '访客'
  username.value = res.username || (role.value === 'admin' ? '馆长' : guestName)
  userId.value = nextUserId
  requiresClaim.value = false
  requiresPin.value = false
  pendingToken.value = ''
  setSessionPendingToken('')
  notifyAuthSuccess()
  persistCurrentProfile()
}

function applyPendingChallenge(
  challenge: 'claim' | 'pin',
  token: string,
  options: {
    persistSessionPending?: boolean
    username?: string
    markUnauthorized?: boolean
    clearError?: boolean
  } = {},
): void {
  pendingToken.value = token
  if (options.persistSessionPending !== false) {
    setSessionPendingToken(token)
  }
  requiresClaim.value = challenge === 'claim'
  requiresPin.value = challenge === 'pin'
  if (options.markUnauthorized) {
    // 立即清除 localStorage 中可能残留的旧馆长/旧会话口令（待校验的访客口令已保存在 sessionStorage），
    // 防止用户刷新页面时残留口令静默恢复旧身份
    setStoredToken('')
    const wasAuthed = authenticated.value
    if (wasAuthed) {
      notifySessionReset()
    }
    authenticated.value = false
    role.value = 'unauthorized'
    userId.value = ''
    if (options.username === undefined) {
      username.value = ''
    }
    setStoredAuthProfile({
      authRequired: authRequired.value,
      authenticated: false,
      role: 'unauthorized',
      username: '',
      userId: '',
    })
  }
  if (options.username !== undefined) {
    username.value = options.username
  }
  if (options.clearError) {
    errorMessage.value = ''
  }
}

const PENDING_TOKEN_SESSION_KEY = 'comic-shelf:pending-token'

export function getSessionPendingToken(): string {
  try {
    return typeof window !== 'undefined'
      ? window.sessionStorage.getItem(PENDING_TOKEN_SESSION_KEY) || ''
      : ''
  } catch {
    return ''
  }
}

export function setSessionPendingToken(token: string): void {
  try {
    if (typeof window !== 'undefined') {
      if (token) {
        window.sessionStorage.setItem(PENDING_TOKEN_SESSION_KEY, token)
      } else {
        window.sessionStorage.removeItem(PENDING_TOKEN_SESSION_KEY)
      }
    }
  } catch {
    // Ignore storage quota or security errors
  }
}

const canWrite = computed(
  () => !authRequired.value || (authenticated.value && role.value === 'admin'),
)
const isGuest = computed(() => authenticated.value && role.value === 'guest')
const isDirectPass = computed(() => authenticated.value && userId.value.startsWith('direct:'))
const directPassComic = computed<{ source: string; sourceId: string } | null>(() => {
  if (!isDirectPass.value) return null
  const parts = userId.value.split(':')
  if (parts.length >= 3 && parts[1] && parts[2]) {
    return { source: parts[1], sourceId: parts.slice(2).join(':') }
  }
  return null
})

// Register 401 listener once at module level with auto-reconnect attempt
let isLoggingOut = false
onUnauthorized(async () => {
  if (reauthenticating.value || isLoggingOut) return
  const prevUserId = userId.value
  const prevRole = role.value
  const wasAuthenticated = authenticated.value && prevRole !== 'unauthorized'
  let preserveGuestOfflineCache = false
  purgeLegacyNonGuestToken()
  const stored = getStoredToken()
  if (stored) {
    reauthenticating.value = true
    try {
      const res = await api.login(stored)
      if (isLoggingOut) return
      if (res.ok) {
        await applyAuthenticatedSession(res, { fallbackRole: 'guest' })
        return
      }
      const challenge = res.requires_pin ? 'pin' : res.requires_claim ? 'claim' : null
      if (challenge) {
        applyPendingChallenge(challenge, stored, {
          username: res.username || '',
          markUnauthorized: true,
        })
        if (wasAuthenticated) {
          void purgeUserOfflineMetadata(prevUserId, prevRole)
        }
        return
      }
    } catch (err: unknown) {
      if (isCredentialRejectedError(err)) {
        setStoredToken('')
      } else {
        preserveGuestOfflineCache = true
      }
    } finally {
      reauthenticating.value = false
    }
  }

  if (isLoggingOut) return
  authenticated.value = false
  role.value = 'unauthorized'
  username.value = ''
  userId.value = ''
  persistCurrentProfile()
  if (wasAuthenticated && !preserveGuestOfflineCache) {
    void purgeUserOfflineMetadata(prevUserId, prevRole)
  }
})

// 同源跨标签页身份同步：监听其他标签页写入 AUTH_PROFILE_STORAGE_KEY 的 storage 事件（不回写防回声）
if (typeof window !== 'undefined') {
  useEventListener(window, 'storage', (event: StorageEvent) => {
    if (isWritingStoredAuthProfile) return
    if (event.key !== null && event.key !== AUTH_PROFILE_STORAGE_KEY) return
    let nextProfile: StoredAuthProfile | null = null
    if (event.newValue) {
      try {
        const parsed: unknown = JSON.parse(event.newValue)
        if (parsed && typeof parsed === 'object') {
          nextProfile = parsed as StoredAuthProfile
        }
      } catch {
        nextProfile = null
      }
    }

    const prevIdentity = normalizeSessionIdentity(authenticated.value, role.value, userId.value)
    if (!nextProfile) {
      if (authenticated.value && authRequired.value) {
        notifySessionReset()
        authenticated.value = false
        role.value = 'unauthorized'
        username.value = ''
        userId.value = ''
      }
      return
    }

    const nextRole = nextProfile.role || 'unauthorized'
    const nextUserId = nextProfile.userId || ''
    const nextAuthed = Boolean(nextProfile.authenticated)
    const nextIdentity = normalizeSessionIdentity(nextAuthed, nextRole, nextUserId)

    if (prevIdentity !== nextIdentity) {
      if (prevIdentity !== 'unauthorized') {
        notifySessionReset()
      }
      authRequired.value = Boolean(nextProfile.authRequired)
      authenticated.value = nextAuthed
      role.value = nextRole
      username.value = nextProfile.username || ''
      userId.value = nextUserId
      if (nextAuthed) {
        notifyAuthSuccess()
      }
    } else {
      authRequired.value = Boolean(nextProfile.authRequired)
      username.value = nextProfile.username || ''
    }
  })
}

export function useAuth() {
  const { toast } = useToast()

  async function checkStatus() {
    checking.value = true
    try {
      purgeLegacyNonGuestToken()
      const prevUserId = userId.value
      const prevRole = role.value
      const prevIdentity = normalizeSessionIdentity(authenticated.value, prevRole, prevUserId)
      const wasAuthenticated = prevIdentity !== 'unauthorized'
      let preserveGuestOfflineCache = false
      const status = await api.authStatus()
      const nextUserId = status.user_id || ''
      const nextIdentity = normalizeSessionIdentity(status.authenticated, status.role, nextUserId)
      const switchedIdentity = prevIdentity !== 'unauthorized' && prevIdentity !== nextIdentity

      // 若服务端免密或已通过 Cookie 认证为馆长/单本直达，主动清空本地可能遗留的任何非普通访客口令
      if (
        (!status.auth_required || status.authenticated) &&
        !isRoamableGuestSession(status.role, nextUserId)
      ) {
        setStoredToken('')
      }

      // 提前探测是否紧接着需要执行 URL 直达或本地访客口令重登，避免在中间身份上多余触发 notifyAuthSuccess
      let urlToken: string | null = null
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search)
        urlToken = params.get('token') || params.get('temp_token')
      }
      const storedBeforeAuth = getStoredToken()
      const willAttemptStoredLogin = Boolean(
        !urlToken && status.auth_required && !status.authenticated && storedBeforeAuth,
      )

      // 先清理旧会话内存与 SW 封面缓存，再写入新身份（确保 sync watcher 载入新用户偏好而非随后被 reset 清空）
      if (switchedIdentity) {
        notifySessionReset()
        await purgeCoverRuntimeCache()
      } else if (status.authenticated && nextUserId.startsWith('direct:')) {
        await purgeCoverRuntimeCache()
      }

      authRequired.value = status.auth_required
      authenticated.value = status.authenticated
      role.value = status.role
      username.value = status.username || (status.role === 'admin' ? '馆长' : '')
      userId.value = nextUserId
      persistCurrentProfile()

      let pendingAuthSuccessNotice = switchedIdentity && authenticated.value
      if (pendingAuthSuccessNotice && !urlToken && !willAttemptStoredLogin) {
        pendingAuthSuccessNotice = false
        notifyAuthSuccess()
      }

      // 0. 支持链接免密直达：若 URL Query 携带 ?token=... 或 ?temp_token=...，自动验证入馆
      if (urlToken) {
        try {
          const res = await api.login(urlToken)
          if (res.ok) {
            pendingAuthSuccessNotice = false
            await applyAuthenticatedSession(res, {
              fallbackRole: 'guest',
            })
            return true
          }
          const challenge = res.requires_claim ? 'claim' : res.requires_pin ? 'pin' : null
          if (challenge) {
            pendingAuthSuccessNotice = false
            applyPendingChallenge(challenge, urlToken, {
              username: res.username || '',
              markUnauthorized: true,
            })
          }
        } catch (err: unknown) {
          setSessionPendingToken('')
          const msg =
            err instanceof Error ? err.message : '该直达通行证已失效或过期，请向馆长申请新凭证'
          toast(msg, 'error')
        } finally {
          // 清理地址栏 token / temp_token 参数，并折叠前导多斜杠防止 //evil.com 触发跨域 SecurityError
          const cleanUrl = new URL(window.location.href)
          cleanUrl.searchParams.delete('token')
          cleanUrl.searchParams.delete('temp_token')
          const safePath = cleanUrl.pathname.replace(/^\/+/, '/') || '/'
          window.history.replaceState(
            window.history.state,
            '',
            safePath + cleanUrl.search + cleanUrl.hash,
          )
        }
      } else {
        // 若 Cookie 未认证但本地存有持证访客漫游口令，尝试恢复访客会话或引导输入 PIN
        const stored = getStoredToken()
        if (status.auth_required && !status.authenticated && stored) {
          try {
            const res = await api.login(stored)
            if (res.ok) {
              pendingAuthSuccessNotice = false
              await applyAuthenticatedSession(res, {
                fallbackRole: 'guest',
                guestFallbackName: '',
              })
              return true
            }
            const challenge = res.requires_claim ? 'claim' : res.requires_pin ? 'pin' : null
            if (challenge) {
              pendingAuthSuccessNotice = false
              applyPendingChallenge(challenge, stored, {
                username: res.username || '',
                markUnauthorized: true,
              })
            }
          } catch (err: unknown) {
            // Only clear stored token when server explicitly rejected credentials (401/403)
            if (!isCredentialRejectedError(err)) {
              preserveGuestOfflineCache = true
            } else {
              setStoredToken('')
              if (!authenticated.value) {
                username.value = ''
                userId.value = ''
                persistCurrentProfile()
              }
            }
          }
        }

        // Check if there is an in-flight pending pass token in sessionStorage (survives tab reload / mobile switch)
        const sessionPending = getSessionPendingToken()
        if (status.auth_required && !authenticated.value && sessionPending && !pendingToken.value) {
          try {
            const res = await api.login(sessionPending)
            if (res.ok) {
              pendingAuthSuccessNotice = false
              await applyAuthenticatedSession(res, { fallbackRole: 'guest' })
              return true
            }
            const challenge = res.requires_claim ? 'claim' : res.requires_pin ? 'pin' : null
            if (challenge) {
              applyPendingChallenge(challenge, sessionPending, {
                persistSessionPending: false,
                username: res.username || '',
              })
            } else {
              setSessionPendingToken('')
            }
          } catch {
            setSessionPendingToken('')
          }
        }
      }

      if (wasAuthenticated && !authenticated.value && !preserveGuestOfflineCache) {
        void purgeUserOfflineMetadata(prevUserId, prevRole)
      }

      if (pendingAuthSuccessNotice && authenticated.value) {
        notifyAuthSuccess()
      }
    } catch {
      /* network or server offline */
      // 离线环境保持由 localStorage 还原的上次登录身份与本地权限
    } finally {
      checking.value = false
    }
    return authenticated.value
  }

  /**
   * 幂等地确保首次鉴权状态探测完成。
   * 路由守卫与 App 启动流程共享同一个 Promise，冷启动直达受保护路由时先等待真实身份落定。
   */
  function ensureAuthReady(): Promise<boolean> {
    if (!authReadyPromise) {
      authReadyPromise = checkStatus()
    }
    return authReadyPromise
  }

  async function login(secret: string, pin?: string): Promise<boolean> {
    if (!secret.trim()) {
      errorMessage.value = '请输入通行口令'
      return false
    }
    submitting.value = true
    errorMessage.value = ''
    try {
      const trimmedSecret = secret.trim()
      const res = await api.login(trimmedSecret, pin?.trim())
      if (res.ok) {
        await applyAuthenticatedSession(res, { fallbackRole: 'admin' })
        return true
      }
      const challenge = res.requires_claim ? 'claim' : res.requires_pin ? 'pin' : null
      if (challenge) {
        applyPendingChallenge(challenge, trimmedSecret, {
          username: res.username || '',
          markUnauthorized: true,
          clearError: true,
        })
      }
      return false
    } catch (err: unknown) {
      errorMessage.value = err instanceof Error ? err.message : '通行口令错误'
      return false
    } finally {
      submitting.value = false
    }
  }

  async function claimPass(pin: string, customUsername?: string): Promise<boolean> {
    const tokenToClaim = pendingToken.value.trim()
    if (!tokenToClaim) {
      errorMessage.value = '通行凭证缺失，请重新输入口令'
      return false
    }
    if (!pin.trim() || !GUEST_PIN_REGEX.test(pin.trim())) {
      errorMessage.value = `PIN 码必须为 ${MIN_GUEST_PIN_LENGTH}~${MAX_GUEST_PIN_LENGTH} 位纯数字`
      return false
    }
    submitting.value = true
    errorMessage.value = ''
    const sanitizedUsername = customUsername
      ? customUsername.replace(/[<>]/g, '').trim().slice(0, MAX_GUEST_NICKNAME_LENGTH) || undefined
      : undefined
    try {
      const res = await api.claimPass({
        token: tokenToClaim,
        pin: pin.trim(),
        username: sanitizedUsername,
      })
      if (res.ok) {
        await applyAuthenticatedSession({ ...res, role: 'guest' }, { fallbackRole: 'guest' })
        toast('借阅通行证认领成功！欢迎入馆', 'success')
        return true
      }
      return false
    } catch (err: unknown) {
      errorMessage.value = err instanceof Error ? err.message : '认领失败，请重试'
      return false
    } finally {
      submitting.value = false
    }
  }

  function resetAuthFormState() {
    requiresClaim.value = false
    requiresPin.value = false
    pendingToken.value = ''
    setSessionPendingToken('')
    errorMessage.value = ''
  }

  async function logout(): Promise<void> {
    isLoggingOut = true
    const prevUserId = userId.value
    const prevRole = role.value
    const currentToken = getStoredToken()
    // 立即清空本地持久化口令并阻断并发 401 自动续登，同时把快照口令透传给注销端点以吊销服务端会话
    setStoredToken('')
    try {
      await api.logout(currentToken || undefined)
    } finally {
      setStoredToken('')
      authenticated.value = false
      role.value = 'unauthorized'
      username.value = ''
      userId.value = ''
      resetAuthFormState()
      persistCurrentProfile()
      notifyUnauthorized()
      await Promise.all([purgeCoverRuntimeCache(), purgeUserOfflineMetadata(prevUserId, prevRole)])
      isLoggingOut = false
      toast('已退出入馆状态', 'info')
    }
  }

  return {
    authRequired,
    authenticated,
    role,
    username,
    userId,
    canWrite,
    isGuest,
    isDirectPass,
    directPassComic,
    checking,
    submitting,
    reauthenticating,
    errorMessage,
    requiresClaim,
    requiresPin,
    pendingToken,
    checkStatus,
    ensureAuthReady,
    login,
    claimPass,
    resetAuthFormState,
    logout,
    getStoredToken,
  }
}
