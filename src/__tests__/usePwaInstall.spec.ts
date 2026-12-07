import { describe, it, expect, vi } from 'vite-plus/test'
import { usePwaInstall } from '@/composables/usePwaInstall'

describe('usePwaInstall composable', () => {
  it('provides reactive PWA install states and platform detection', () => {
    const { canInstall, isStandalone, isIos, showIosGuide, installApp } = usePwaInstall()

    expect(typeof canInstall.value).toBe('boolean')
    expect(typeof isStandalone.value).toBe('boolean')
    expect(typeof isIos.value).toBe('boolean')
    expect(typeof showIosGuide.value).toBe('boolean')
    expect(typeof installApp).toBe('function')
  })

  it('handles installApp safely when no prompt is available', async () => {
    const { installApp } = usePwaInstall()
    const result = await installApp()
    expect(result).toBe(false)
  })

  it('triggers prompt when deferredPrompt exists', async () => {
    const { canInstall, installApp } = usePwaInstall()
    const promptMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const fakeEvent = {
      preventDefault: vi.fn<() => void>(),
      prompt: promptMock,
      userChoice: Promise.resolve({ outcome: 'accepted', platform: 'web' }),
      platforms: ['web'],
    }

    // Simulate beforeinstallprompt event
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt'), fakeEvent))

    expect(canInstall.value).toBe(true)
    const installed = await installApp()
    expect(promptMock).toHaveBeenCalled()
    expect(installed).toBe(true)
    expect(canInstall.value).toBe(false)
  })

  it('reacts to (display-mode: standalone) media query changes and updates canInstall', async () => {
    const originalMatchMedia = window.matchMedia
    let matches = false
    const listeners = new Set<(event: MediaQueryListEvent) => void>()

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn<(query: string) => MediaQueryList>((query: string) => ({
        matches,
        media: query,
        onchange: null,
        addEventListener: (_type: string, cb: EventListenerOrEventListenerObject | null) => {
          if (typeof cb === 'function') listeners.add(cb as (event: MediaQueryListEvent) => void)
        },
        removeEventListener: (_type: string, cb: EventListenerOrEventListenerObject | null) => {
          if (typeof cb === 'function') listeners.delete(cb as (event: MediaQueryListEvent) => void)
        },
        addListener: vi.fn<() => void>(),
        removeListener: vi.fn<() => void>(),
        dispatchEvent: () => true,
      })),
    })

    try {
      vi.resetModules()
      const { usePwaInstall: useFreshPwaInstall } = await import('@/composables/usePwaInstall')
      const { isStandalone, canInstall } = useFreshPwaInstall()

      expect(isStandalone.value).toBe(false)

      // Capture install prompt while not standalone
      const fakeEvent = {
        preventDefault: vi.fn<() => void>(),
        prompt: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
        userChoice: Promise.resolve({ outcome: 'dismissed' as const, platform: 'web' }),
        platforms: ['web'],
      }
      window.dispatchEvent(Object.assign(new Event('beforeinstallprompt'), fakeEvent))
      expect(canInstall.value).toBe(true)

      // Transition into standalone mode via media query change event
      matches = true
      for (const listener of listeners) {
        listener({ matches: true, media: '(display-mode: standalone)' } as MediaQueryListEvent)
      }
      expect(isStandalone.value).toBe(true)
      expect(canInstall.value).toBe(false)

      // Transition back out of standalone mode
      matches = false
      for (const listener of listeners) {
        listener({ matches: false, media: '(display-mode: standalone)' } as MediaQueryListEvent)
      }
      expect(isStandalone.value).toBe(false)
      expect(canInstall.value).toBe(true)
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      })
      vi.resetModules()
    }
  })

  it('preserves iOS navigator.standalone fallback for isStandalone', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(navigator, 'standalone')
    Object.defineProperty(navigator, 'standalone', {
      configurable: true,
      value: true,
    })

    try {
      vi.resetModules()
      const { usePwaInstall: useFreshPwaInstall } = await import('@/composables/usePwaInstall')
      const { isStandalone, showIosGuide } = useFreshPwaInstall()
      expect(isStandalone.value).toBe(true)
      expect(showIosGuide.value).toBe(false)
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(navigator, 'standalone', originalDescriptor)
      } else {
        delete (navigator as unknown as { standalone?: boolean }).standalone
      }
      vi.resetModules()
    }
  })
})
