import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { api } from '@/api/client'
import { useAppSettings } from '@/stores/settings'
import { createTestPinia } from './testUtils'
import type { DownloadConcurrency } from '@/types'

const SETTINGS: DownloadConcurrency = {
  limit: 3,
  min: 1,
  max: 16,
  env_controlled: false,
}

describe('useAppSettings store', () => {
  beforeEach(() => {
    localStorage.clear()
    createTestPinia()
  })

  it('rolls back optimistic concurrency and persisted preference when update fails', async () => {
    vi.spyOn(api, 'setDownloadConcurrency')
      .mockResolvedValueOnce({ ...SETTINGS, limit: 4 })
      .mockRejectedValueOnce(new Error('network down'))

    const store = useAppSettings()
    expect(await store.set(4)).toBe(true)
    expect(store.concurrency).toBe(4)
    expect(store.updating).toBe(false)

    expect(await store.set(6)).toBe(false)
    expect(store.concurrency).toBe(4)
    expect(store.updating).toBe(false)
    expect(localStorage.getItem('comic-shelf:download-concurrency:v1')).toBe('4')
  })

  it('blocks overlapping updates while a request is in flight', async () => {
    const deferred = Promise.withResolvers<DownloadConcurrency>()
    const spy = vi.spyOn(api, 'setDownloadConcurrency').mockReturnValue(deferred.promise)

    const store = useAppSettings()
    const first = store.set(5)
    expect(store.updating).toBe(true)
    expect(await store.set(6)).toBe(false)
    expect(spy).toHaveBeenCalledTimes(1)

    deferred.resolve({ ...SETTINGS, limit: 5 })
    expect(await first).toBe(true)
    expect(store.concurrency).toBe(5)
    expect(store.updating).toBe(false)
  })

  it('rejects non-finite concurrency values without mutating state or localStorage', async () => {
    const spy = vi.spyOn(api, 'setDownloadConcurrency')
    const store = useAppSettings()
    const before = store.concurrency

    expect(await store.set(Number.NaN)).toBe(false)
    expect(await store.set(Number.POSITIVE_INFINITY)).toBe(false)
    expect(spy).not.toHaveBeenCalled()
    expect(store.concurrency).toBe(before)
    expect(localStorage.getItem('comic-shelf:download-concurrency:v1')).not.toBe('NaN')
  })
})
