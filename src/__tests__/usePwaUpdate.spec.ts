import { describe, it, expect, vi } from 'vite-plus/test'
import { usePwaUpdate } from '@/composables/usePwaUpdate'
import { useSystemEvents } from '@/composables/useSystemEvents'

describe('usePwaUpdate & useSystemEvents composables', () => {
  it('manages PWA refresh prompt state properly', () => {
    const { needRefresh, hasDismissedPrompt, showPrompt, dismissPrompt } = usePwaUpdate()

    needRefresh.value = false
    hasDismissedPrompt.value = false
    expect(showPrompt.value).toBe(false)

    needRefresh.value = true
    expect(showPrompt.value).toBe(true)

    dismissPrompt()
    expect(hasDismissedPrompt.value).toBe(true)
    expect(showPrompt.value).toBe(false)
  })

  it('defers SW registration until window load fires once when document is not complete', async () => {
    const originalReadyState = Object.getOwnPropertyDescriptor(document, 'readyState')
    const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')
    const scheduleBackgroundTaskMock = vi.fn<() => void>()

    Object.defineProperty(document, 'readyState', {
      configurable: true,
      value: 'interactive',
    })
    if (!('serviceWorker' in navigator)) {
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: { addEventListener: vi.fn<() => void>() },
      })
    }

    try {
      vi.resetModules()
      vi.doMock('@/composables/useIdlePrefetch', () => ({
        scheduleBackgroundTask: scheduleBackgroundTaskMock,
      }))
      const { usePwaUpdate: useFreshPwaUpdate } = await import('@/composables/usePwaUpdate')
      useFreshPwaUpdate()

      expect(scheduleBackgroundTaskMock).not.toHaveBeenCalled()

      window.dispatchEvent(new Event('load'))
      expect(scheduleBackgroundTaskMock).toHaveBeenCalledTimes(1)

      // { once: true } prevents duplicate registration scheduling
      window.dispatchEvent(new Event('load'))
      expect(scheduleBackgroundTaskMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.doUnmock('@/composables/useIdlePrefetch')
      if (originalReadyState) {
        Object.defineProperty(document, 'readyState', originalReadyState)
      } else {
        delete (document as unknown as { readyState?: string }).readyState
      }
      if (originalServiceWorker) {
        Object.defineProperty(navigator, 'serviceWorker', originalServiceWorker)
      } else {
        delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker
      }
      vi.resetModules()
    }
  })

  it('manages SSE system events state properly', () => {
    const { isConnected, isSleeping } = useSystemEvents()
    expect(isConnected.value).toBe(false)
    expect(isSleeping.value).toBe(false)
  })
})
