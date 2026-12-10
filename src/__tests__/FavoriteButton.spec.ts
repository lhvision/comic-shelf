import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import FavoriteButton from '@/components/FavoriteButton.vue'

const mockSetFavorite =
  vi.fn<(source: string, sourceId: string, favorite: boolean) => Promise<{ ok: boolean }>>()
vi.mock('@/api/client', () => ({
  api: {
    setFavorite: (source: string, sourceId: string, favorite: boolean) =>
      mockSetFavorite(source, sourceId, favorite),
  },
}))

const mockToast = vi.fn<(msg: string, type?: string) => void>()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({
    toast: mockToast,
  }),
}))

const mockRecordOfflineAction =
  vi.fn<(type: string, payload: Record<string, unknown>) => Promise<boolean>>()
vi.mock('@/composables/useOfflineSync', () => ({
  useOfflineSync: () => ({
    recordOfflineAction: mockRecordOfflineAction,
  }),
}))

describe('FavoriteButton component', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSetFavorite.mockResolvedValue({ ok: true })
    mockRecordOfflineAction.mockResolvedValue(true)
  })

  it('renders correct state and aria-pressed with optional comicTitle context', () => {
    const wrapper = mount(FavoriteButton, {
      props: {
        source: 'jm',
        sourceId: '123456',
        favorite: false,
        comicTitle: '纸间测试卷',
      },
    })

    const btn = wrapper.find('.favorite-button')
    expect(btn.exists()).toBe(true)
    expect(btn.attributes('aria-pressed')).toBe('false')
    expect(btn.attributes('aria-label')).toBe('标记喜欢《纸间测试卷》')
    expect(btn.attributes('aria-busy')).toBeUndefined()

    const whitespaceTitleWrapper = mount(FavoriteButton, {
      props: {
        source: 'jm',
        sourceId: '123456',
        favorite: false,
        comicTitle: '   ',
      },
    })
    expect(whitespaceTitleWrapper.find('.favorite-button').attributes('aria-label')).toBe(
      '标记喜欢',
    )
  })

  it('sets aria-busy while request is pending and clears it on settle', async () => {
    const deferred = Promise.withResolvers<{ ok: boolean }>()
    mockSetFavorite.mockReturnValueOnce(deferred.promise)

    const wrapper = mount(FavoriteButton, {
      props: {
        source: 'jm',
        sourceId: '123456',
        favorite: false,
      },
    })

    const btn = wrapper.find('.favorite-button')
    const clickPromise = btn.trigger('click')
    await nextTick()
    expect(btn.attributes('aria-busy')).toBe('true')
    expect(btn.attributes('disabled')).toBeDefined()

    deferred.resolve({ ok: true })
    await clickPromise
    await nextTick()
    expect(btn.attributes('aria-busy')).toBeUndefined()
    expect(btn.attributes('disabled')).toBeUndefined()
  })

  it('emits toggled and calls api.setFavorite on click', async () => {
    const wrapper = mount(FavoriteButton, {
      props: {
        source: 'jm',
        sourceId: '123456',
        favorite: false,
      },
    })

    await wrapper.find('.favorite-button').trigger('click')

    expect(wrapper.emitted('toggled')).toBeTruthy()
    expect(wrapper.emitted('toggled')?.[0]).toEqual([true])
    expect(mockSetFavorite).toHaveBeenCalledWith('jm', '123456', true)
  })

  it('rolls back optimistic state and shows toast when api call fails', async () => {
    mockSetFavorite.mockRejectedValue(new Error('Network error'))

    const wrapper = mount(FavoriteButton, {
      props: {
        source: 'jm',
        sourceId: '123456',
        favorite: false,
      },
    })

    await wrapper.find('.favorite-button').trigger('click')

    const emitted = wrapper.emitted('toggled')
    expect(emitted).toHaveLength(2)
    // 第一次乐观触发
    expect(emitted?.[0]).toEqual([true])
    // 第二次回滚
    expect(emitted?.[1]).toEqual([false])
    expect(mockToast).toHaveBeenCalledWith('Network error', 'error')
  })

  it('records offline action and does not roll back when navigator is offline', async () => {
    mockSetFavorite.mockRejectedValue(new TypeError('Failed to fetch'))
    const originalOnLine = navigator.onLine
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })

    try {
      const wrapper = mount(FavoriteButton, {
        props: {
          source: 'jm',
          sourceId: '123456',
          favorite: false,
        },
      })

      await wrapper.find('.favorite-button').trigger('click')

      const emitted = wrapper.emitted('toggled')
      expect(emitted).toHaveLength(1)
      expect(emitted?.[0]).toEqual([true])
      expect(mockRecordOfflineAction).toHaveBeenCalledWith('favorite', {
        source: 'jm',
        sourceId: '123456',
        favorite: true,
      })
      expect(mockToast).toHaveBeenCalledWith('离线已记录，联网后自动同步', 'info')
    } finally {
      Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true })
    }
  })

  it('rolls back optimistic state when offline enqueue fails', async () => {
    mockSetFavorite.mockRejectedValue(new TypeError('Failed to fetch'))
    mockRecordOfflineAction.mockResolvedValueOnce(false)
    const originalOnLine = navigator.onLine
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })

    try {
      const wrapper = mount(FavoriteButton, {
        props: {
          source: 'jm',
          sourceId: '123456',
          favorite: false,
        },
      })

      await wrapper.find('.favorite-button').trigger('click')

      const emitted = wrapper.emitted('toggled')
      expect(emitted).toHaveLength(2)
      expect(emitted?.[0]).toEqual([true])
      expect(emitted?.[1]).toEqual([false])
      expect(wrapper.find('.favorite-button').attributes('aria-pressed')).toBe('false')
      expect(mockToast).toHaveBeenCalledWith('离线记录失败，请检查浏览器存储权限后重试', 'error')
    } finally {
      Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true })
    }
  })

  it('does not render button when interactive is false and omits badge when not favorited', () => {
    const favoritedReadOnly = mount(FavoriteButton, {
      props: {
        source: 'jm',
        sourceId: '123456',
        favorite: true,
        interactive: false,
        comicTitle: '纸间测试卷',
      },
    })

    expect(favoritedReadOnly.find('.favorite-button').exists()).toBe(false)
    const badge = favoritedReadOnly.find('.favorite-badge')
    expect(badge.exists()).toBe(true)
    expect(badge.attributes('aria-label')).toBe('已标记喜欢《纸间测试卷》')

    const unfavoritedReadOnly = mount(FavoriteButton, {
      props: {
        source: 'jm',
        sourceId: '123456',
        favorite: false,
        interactive: false,
      },
    })

    expect(unfavoritedReadOnly.find('.favorite-button').exists()).toBe(false)
    expect(unfavoritedReadOnly.find('.favorite-badge').exists()).toBe(false)
  })

  it('uses glossary-aligned fallback error copy for non-Error failures', async () => {
    mockSetFavorite.mockRejectedValue('unknown failure')

    const wrapper = mount(FavoriteButton, {
      props: {
        source: 'jm',
        sourceId: '123456',
        favorite: false,
      },
    })

    await wrapper.find('.favorite-button').trigger('click')
    expect(mockToast).toHaveBeenCalledWith('更新喜欢状态失败，请稍后重试', 'error')
  })
})
