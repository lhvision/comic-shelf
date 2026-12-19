import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { nextTick } from 'vue'
import { notifySessionReset } from '@/api/core/http'
import { useAuth } from '@/composables/useAuth'
import {
  OVERRIDES_KEY,
  SETTINGS_KEY,
  WIDE_VIEWPORT_QUERY,
  useReaderSettings,
} from '@/composables/useReaderSettings'

type MediaChangeListener = (event: MediaQueryListEvent) => void

const listeners = new Set<MediaChangeListener>()
let matchesWide = true

function setViewport(wide: boolean): void {
  matchesWide = wide
  for (const listener of listeners) {
    listener({ matches: wide, media: WIDE_VIEWPORT_QUERY } as MediaQueryListEvent)
  }
}

describe('useReaderSettings narrow viewport clamp persistence', () => {
  beforeEach(() => {
    localStorage.clear()
    matchesWide = true
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn<(query: string) => MediaQueryList>((query: string) => {
        return {
          matches: query === WIDE_VIEWPORT_QUERY ? matchesWide : false,
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
            if (type === 'change' && typeof listener === 'function') {
              listeners.add(listener as unknown as MediaChangeListener)
            }
          },
          removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
            if (type === 'change' && typeof listener === 'function') {
              listeners.delete(listener as unknown as MediaChangeListener)
            }
          },
          dispatchEvent: () => false,
        } as unknown as MediaQueryList
      }),
    })

    setViewport(true)

    const { authRequired, authenticated, role, userId } = useAuth()
    authRequired.value = false
    authenticated.value = true
    role.value = 'admin'
    userId.value = ''
    notifySessionReset()
    const { clearActiveComic, reset } = useReaderSettings()
    clearActiveComic()
    reset()
  })

  it('does not overwrite global 4-page preference when clamped by narrow viewport and restores it on widen', async () => {
    const { settings, reset } = useReaderSettings()
    reset()
    expect(settings.pagesPerView).toBe(1)

    settings.pagesPerView = 4
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}').pagesPerView).toBe(4)

    setViewport(false)
    await nextTick()
    expect(settings.pagesPerView).toBe(1)

    // 窄屏期间的其它设置变更也不得顺手把 pagesPerView 1 写回覆盖原始 4 连页偏好
    settings.fit = 'width'
    await nextTick()
    const persisted = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')
    expect(persisted.fit).toBe('width')
    expect(persisted.pagesPerView).toBe(4)

    setViewport(true)
    await nextTick()
    expect(settings.pagesPerView).toBe(4)
  })

  it('does not create a per-comic override merely from narrow viewport clamping', async () => {
    const { settings, applyComicPreferences, hasActiveOverride, clearActiveComic } =
      useReaderSettings()
    settings.pagesPerView = 4 // 无活跃单本上下文时写入全局基线
    applyComicPreferences('jm', 'inherit-wide', [])
    expect(hasActiveOverride.value).toBe(false)
    expect(settings.pagesPerView).toBe(4)

    setViewport(false)
    await nextTick()
    expect(settings.pagesPerView).toBe(1)
    expect(hasActiveOverride.value).toBe(false)

    setViewport(true)
    await nextTick()
    expect(settings.pagesPerView).toBe(4)
    expect(hasActiveOverride.value).toBe(false)
    clearActiveComic()
  })

  it('preserves per-comic 4-page override while narrow and restores it when viewport widens', async () => {
    const { settings, applyComicPreferences, clearActiveComic } = useReaderSettings()
    applyComicPreferences('jm', 'comic-wide', [])
    settings.pagesPerView = 4
    expect(
      JSON.parse(localStorage.getItem(OVERRIDES_KEY) || '{}')['jm:comic-wide'].pagesPerView,
    ).toBe(4)

    setViewport(false)
    await nextTick()
    expect(settings.pagesPerView).toBe(1)
    settings.direction = 'rtl'
    await nextTick()
    expect(JSON.parse(localStorage.getItem(OVERRIDES_KEY) || '{}')['jm:comic-wide']).toMatchObject({
      pagesPerView: 4,
      direction: 'rtl',
    })

    setViewport(true)
    await nextTick()
    expect(settings.pagesPerView).toBe(4)
    clearActiveComic()
  })
})
