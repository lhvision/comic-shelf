import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { useGuestPasses } from '@/composables/useGuestPasses'
import { api } from '@/api/client'
import type { GuestPass } from '@/types'

const sessionResetCallbacks = vi.hoisted(() => new Set<() => void>())

vi.mock('@/api/client', () => ({
  onSessionReset: vi.fn<(cb: () => void) => () => void>((cb) => {
    sessionResetCallbacks.add(cb)
    return () => sessionResetCallbacks.delete(cb)
  }),
  api: {
    getCuratorPasses: vi.fn<(options?: { signal?: AbortSignal }) => Promise<GuestPass[]>>(),
    createCuratorPass: vi.fn<() => Promise<GuestPass>>(),
    updateCuratorPass: vi.fn<() => Promise<GuestPass>>(),
    deleteCuratorPass: vi.fn<() => Promise<{ ok: boolean }>>(),
    deleteCuratorPassDevice: vi.fn<() => Promise<{ ok: boolean }>>(),
  },
}))

const mockToast = vi.fn<(msg: string, type?: string) => void>()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ toast: mockToast }),
}))

describe('useGuestPasses', () => {
  const origExecCommandDesc = Object.getOwnPropertyDescriptor(document, 'execCommand')

  beforeEach(() => {
    vi.clearAllMocks()
    Object.defineProperty(document, 'execCommand', {
      value: vi.fn<(cmd: string) => boolean>(() => true),
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    if (origExecCommandDesc) {
      Object.defineProperty(document, 'execCommand', origExecCommandDesc)
    } else {
      delete (document as unknown as { execCommand?: unknown }).execCommand
    }
  })

  it('fetches passes and updates state', async () => {
    const mockPasses: GuestPass[] = [
      {
        id: 1,
        username: 'FriendA',
        token: 'token12345678901234567890123456',
        expires_at: 1800000000,
        is_active: true,
        is_expired: false,
        max_devices: 2,
        device_count: 0,
        devices: [],
        activation_status: 'pending',
        created_at: 1700000000,
        updated_at: 1700000000,
      },
    ]
    vi.mocked(api.getCuratorPasses).mockResolvedValueOnce(mockPasses)

    const { passes, fetchPasses, loading } = useGuestPasses()
    expect(loading.value).toBe(false)
    await fetchPasses()
    expect(passes.value).toEqual(mockPasses)
  })

  it('creates pass and prepends to list', async () => {
    const newPass: GuestPass = {
      id: 2,
      username: 'FriendB',
      token: 'token22222222222222222222222222',
      expires_at: null,
      is_active: true,
      is_expired: false,
      max_devices: 2,
      device_count: 0,
      devices: [],
      activation_status: 'pending',
      created_at: 1700000000,
      updated_at: 1700000000,
    }
    vi.mocked(api.createCuratorPass).mockResolvedValueOnce(newPass)

    const { createPass, passes } = useGuestPasses()
    const created = await createPass({ username: 'FriendB', expires_days: null })
    expect(created).toEqual(newPass)
    expect(passes.value[0]).toEqual(newPass)
  })

  it('renews pass and updates in list', async () => {
    const updated: GuestPass = {
      id: 1,
      username: 'FriendA',
      token: 'token12345678901234567890123456',
      expires_at: 1900000000,
      is_active: true,
      is_expired: false,
      max_devices: 2,
      device_count: 0,
      devices: [],
      activation_status: 'pending',
      created_at: 1700000000,
      updated_at: 1700000100,
    }
    vi.mocked(api.updateCuratorPass).mockResolvedValueOnce(updated)

    const { renewPass, passes } = useGuestPasses()
    passes.value = [{ ...updated, expires_at: 1800000000 }]
    await renewPass(1, 30)
    expect(passes.value[0]?.expires_at).toBe(1900000000)
  })

  it('deletes pass and removes from list', async () => {
    vi.mocked(api.deleteCuratorPass).mockResolvedValueOnce({ ok: true })

    const { removePass, passes } = useGuestPasses()
    passes.value = [
      {
        id: 99,
        username: 'RemoveMe',
        token: 'token99999999999999999999999999',
        expires_at: null,
        is_active: true,
        is_expired: false,
        max_devices: 2,
        device_count: 0,
        devices: [],
        activation_status: 'pending',
        created_at: 1700000000,
        updated_at: 1700000000,
      },
    ]
    await removePass(99)
    expect(passes.value).toHaveLength(0)
  })

  it('removes device and updates pass status in list', async () => {
    vi.mocked(api.deleteCuratorPassDevice).mockResolvedValueOnce({ ok: true })

    const { removeDevice, passes } = useGuestPasses()
    passes.value = [
      {
        id: 10,
        username: 'UserMulti',
        token: 'tokenmulti12345678901234567890',
        expires_at: null,
        is_active: true,
        is_expired: false,
        max_devices: 2,
        device_count: 1,
        devices: [
          {
            id: 101,
            pass_id: 10,
            device_token: 'devtoken1',
            device_name: 'iPhone · Safari',
            user_agent: 'iPhone',
            last_ip: '1.2.3.4',
            created_at: 1700000000,
            last_active_at: 1700000000,
          },
        ],
        activation_status: 'active',
        created_at: 1700000000,
        updated_at: 1700000000,
      },
    ]

    const ok = await removeDevice(10, 101)
    expect(ok).toBe(true)
    expect(passes.value[0]?.device_count).toBe(0)
    expect(passes.value[0]?.activation_status).toBe('pending')
    expect(passes.value[0]?.devices).toHaveLength(0)
  })

  it('copyToken warns when device_count > 0 and succeeds cleanly when 0', async () => {
    const { copyToken } = useGuestPasses()

    // Pass with 1 device
    const activePass: GuestPass = {
      id: 20,
      username: 'UsedUser',
      token: 'tokentokentoken',
      expires_at: null,
      is_active: true,
      is_expired: false,
      max_devices: 2,
      device_count: 1,
      devices: [],
      activation_status: 'active',
      created_at: 1700000000,
      updated_at: 1700000000,
    }
    await copyToken(activePass)
    expect(mockToast).toHaveBeenCalledWith(expect.stringContaining('谨防设备互挤'), 'info')

    mockToast.mockClear()

    // Pass with 0 devices
    const freshPass: GuestPass = {
      ...activePass,
      device_count: 0,
      activation_status: 'pending',
    }
    await copyToken(freshPass)
    expect(mockToast).toHaveBeenCalledWith(expect.stringContaining('可安心发放给新朋友'), 'success')
  })

  it('copyShareLink formats direct link and triggers toast', async () => {
    const { copyShareLink } = useGuestPasses()
    const pass: GuestPass = {
      id: 99,
      username: 'DirectFriend',
      token: 'guest-secret-456',
      expires_at: null,
      is_active: true,
      is_expired: false,
      max_devices: 2,
      device_count: 0,
      devices: [],
      activation_status: 'pending',
      created_at: 1700000000,
      updated_at: 1700000000,
    }

    const ok = await copyShareLink(pass)
    expect(ok).toBe(true)
    expect(mockToast).toHaveBeenCalledWith('专属直达链接已复制，朋友打开即可免密入馆', 'success')
  })

  it('falls back to legacy execCommand copy on plain-HTTP NAS when navigator.clipboard is unavailable', async () => {
    const origClipboardDesc = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    const execCommandMock = vi.fn<(cmd: string) => boolean>(() => true)
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    })
    Object.defineProperty(document, 'execCommand', {
      value: execCommandMock,
      configurable: true,
      writable: true,
    })

    try {
      const { copyToken, copyShareLink } = useGuestPasses()
      expect(await copyToken('lan-pass-tok')).toBe(true)
      expect(await copyShareLink('lan-pass-tok')).toBe(true)
      expect(execCommandMock).toHaveBeenCalledWith('copy')
      expect(execCommandMock).toHaveBeenCalledTimes(2)
    } finally {
      if (origClipboardDesc) {
        Object.defineProperty(navigator, 'clipboard', origClipboardDesc)
      } else {
        delete (navigator as unknown as { clipboard?: unknown }).clipboard
      }
    }
  })

  it('supports passes with is_cooling_locked and is_rate_limited flags', async () => {
    const lockedPass: GuestPass = {
      id: 3,
      username: 'Abuser',
      token: 'token33333333333333333333333333',
      expires_at: null,
      is_active: true,
      is_expired: false,
      max_devices: 2,
      device_count: 2,
      devices: [],
      activation_status: 'full',
      is_cooling_locked: true,
      is_rate_limited: true,
      created_at: 1700000000,
      updated_at: 1700000000,
    }
    vi.mocked(api.getCuratorPasses).mockResolvedValueOnce([lockedPass])
    const { passes, fetchPasses } = useGuestPasses()
    await fetchPasses()
    expect(passes.value[0]?.is_cooling_locked).toBe(true)
    expect(passes.value[0]?.is_rate_limited).toBe(true)
  })

  it('deduplicates concurrent createPass calls and blocks closeModal while creating or operating', async () => {
    const newPass: GuestPass = {
      id: 42,
      username: 'ConcurrentGuest',
      token: 'token42424242424242424242424242',
      expires_at: null,
      is_active: true,
      is_expired: false,
      max_devices: 2,
      device_count: 0,
      devices: [],
      activation_status: 'pending',
      created_at: 1700000000,
      updated_at: 1700000000,
    }
    const { promise: pendingCreate, resolve: resolveCreate } = Promise.withResolvers<GuestPass>()
    vi.mocked(api.createCuratorPass).mockReturnValueOnce(pendingCreate)
    vi.mocked(api.getCuratorPasses).mockResolvedValueOnce([])

    const { createPass, creating, openModal, closeModal, modalVisible } = useGuestPasses()
    openModal()
    expect(modalVisible.value).toBe(true)

    const first = createPass({ username: 'ConcurrentGuest', expires_days: null })
    expect(creating.value).toBe(true)
    const second = await createPass({ username: 'ConcurrentGuest', expires_days: null })
    expect(second).toBeNull()
    expect(api.createCuratorPass).toHaveBeenCalledTimes(1)

    // Programmatic closeModal must be ignored while creating is in flight
    closeModal()
    expect(modalVisible.value).toBe(true)

    resolveCreate(newPass)
    expect(await first).toEqual(newPass)
    expect(creating.value).toBe(false)

    closeModal()
    expect(modalVisible.value).toBe(false)
  })

  it('aborts in-flight fetchPasses and drops stale mutations/toasts across session reset', async () => {
    const fetchDeferred = Promise.withResolvers<GuestPass[]>()
    let capturedSignal: AbortSignal | undefined
    vi.mocked(api.getCuratorPasses).mockImplementationOnce((opts) => {
      capturedSignal = opts?.signal
      return fetchDeferred.promise
    })

    const createDeferred = Promise.withResolvers<GuestPass>()
    vi.mocked(api.createCuratorPass).mockReturnValueOnce(createDeferred.promise)

    const { fetchPasses, createPass, passes, loading, creating } = useGuestPasses()
    const fetchPromise = fetchPasses()
    const createPromise = createPass({ username: 'StaleGuest', expires_days: null })
    expect(loading.value).toBe(true)
    expect(creating.value).toBe(true)
    expect(capturedSignal?.aborted).toBe(false)

    // Session reset happens while requests are in flight
    for (const cb of sessionResetCallbacks) cb()
    expect(capturedSignal?.aborted).toBe(true)
    expect(loading.value).toBe(false)
    expect(creating.value).toBe(false)

    // Stale responses settle after session reset -> must NOT pollute passes or toast
    fetchDeferred.resolve([
      {
        id: 88,
        username: 'LeakedPass',
        token: 'leaked-token',
        expires_at: null,
        is_active: true,
        is_expired: false,
        max_devices: 2,
        device_count: 0,
        devices: [],
        activation_status: 'pending',
        created_at: 1700000000,
        updated_at: 1700000000,
      },
    ])
    createDeferred.reject(new Error('401 Unauthorized'))

    await fetchPromise
    expect(await createPromise).toBeNull()
    expect(passes.value).toEqual([])
    expect(mockToast).not.toHaveBeenCalled()
  })
})
