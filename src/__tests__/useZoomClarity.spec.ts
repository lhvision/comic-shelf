import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { notifyAuthSuccess, notifySessionReset } from '@/api/core/http'
import { useAuth } from '@/composables/useAuth'
import {
  AI_CLARITY_OPTION,
  CLARITY_OPTIONS,
  CLARITY_STORAGE_KEY,
  LOW_RES_WIDTH_THRESHOLD,
  MAX_CLARITY_ENTRIES,
  getAvailableClarityOptions,
  getClarityStorageKey,
  isLowResPageWidth,
  makeClarityComicKey,
  normalizeClarityLevel,
  resolveEffectiveClarityLevel,
  useZoomClarity,
} from '@/composables/useZoomClarity'
import { OVERRIDES_KEY, useReaderSettings } from '@/composables/useReaderSettings'

describe('useZoomClarity composable', () => {
  beforeEach(() => {
    localStorage.clear()
    const { authRequired, authenticated, role, userId } = useAuth()
    authRequired.value = false
    authenticated.value = true
    role.value = 'admin'
    userId.value = ''
    notifySessionReset()
    const { setActiveComic, clearClarity, setAiUpscaleSupported, setAiUpscaleStatus } =
      useZoomClarity()
    setActiveComic(null)
    clearClarity()
    setAiUpscaleSupported(false)
    setAiUpscaleStatus('idle')
    const { clearActiveComic, reset } = useReaderSettings()
    clearActiveComic()
    reset()
  })

  it('defaults to off globally and exposes canonical threshold and dynamic 3/4-tier options', () => {
    const {
      activeComicKey,
      clarityLevel,
      effectiveClarityLevel,
      availableClarityOptions,
      setAiUpscaleSupported,
    } = useZoomClarity()

    expect(activeComicKey.value).toBeNull()
    expect(clarityLevel.value).toBe('off')
    expect(effectiveClarityLevel.value).toBe('off')
    expect(LOW_RES_WIDTH_THRESHOLD).toBe(900)
    expect(CLARITY_OPTIONS.map((item) => item.value)).toEqual(['off', 'soft', 'sharp'])
    expect(AI_CLARITY_OPTION).toEqual({ value: 'ai', label: '高清修复' })
    expect(availableClarityOptions.value.map((item) => item.value)).toEqual([
      'off',
      'soft',
      'sharp',
    ])
    expect(getAvailableClarityOptions(false).map((item) => item.value)).toEqual([
      'off',
      'soft',
      'sharp',
    ])
    expect(getAvailableClarityOptions(true).map((item) => item.value)).toEqual([
      'off',
      'soft',
      'sharp',
      'ai',
    ])
    expect(resolveEffectiveClarityLevel('ai', false)).toBe('soft')
    expect(resolveEffectiveClarityLevel('ai', true)).toBe('ai')
    expect(resolveEffectiveClarityLevel('sharp', false)).toBe('sharp')

    setAiUpscaleSupported(true)
    expect(availableClarityOptions.value.map((item) => item.value)).toEqual([
      'off',
      'soft',
      'sharp',
      'ai',
    ])

    expect(isLowResPageWidth(900)).toBe(true)
    expect(isLowResPageWidth(650)).toBe(true)
    expect(isLowResPageWidth(901)).toBe(false)
    expect(isLowResPageWidth(0)).toBe(false)
    expect(isLowResPageWidth(null)).toBe(false)
    expect(isLowResPageWidth(Number.NaN)).toBe(false)
    expect(makeClarityComicKey('jm', '12345')).toBe('jm:12345')
    expect(makeClarityComicKey('', '12345')).toBeNull()
  })

  it('persists all 4 per-comic clarity levels in one key and supports targeted clearing', () => {
    const {
      activeComicKey,
      clarityLevel,
      effectiveClarityLevel,
      aiUpscaleStatus,
      setActiveComic,
      setClarityLevel,
      clearClarity,
      setAiUpscaleSupported,
      setAiUpscaleStatus,
    } = useZoomClarity()

    setActiveComic('jm:10001')
    expect(activeComicKey.value).toBe('jm:10001')
    expect(clarityLevel.value).toBe('off')

    setClarityLevel('soft')
    expect(clarityLevel.value).toBe('soft')

    setClarityLevel('sharp')
    expect(clarityLevel.value).toBe('sharp')

    // Switch to another comic: unaffected, defaults to off
    setActiveComic('copymanga:20002')
    expect(clarityLevel.value).toBe('off')
    setClarityLevel('soft')
    expect(clarityLevel.value).toBe('soft')

    // Return to first comic: retains 'sharp'
    setActiveComic('jm:10001')
    expect(clarityLevel.value).toBe('sharp')

    // Enable hardware AI support and persist 'ai'
    setAiUpscaleSupported(true)
    setClarityLevel('ai')
    expect(clarityLevel.value).toBe('ai')
    expect(effectiveClarityLevel.value).toBe('ai')

    const storedAfterAi = JSON.parse(localStorage.getItem(CLARITY_STORAGE_KEY) || '{}')
    expect(storedAfterAi['jm:10001']).toBe('ai')

    // Setting live status then leaving 'ai' resets status to 'idle'
    setAiUpscaleStatus('ready')
    setClarityLevel('off')
    expect(clarityLevel.value).toBe('off')
    expect(aiUpscaleStatus.value).toBe('idle')
    const storedAfterOff = JSON.parse(localStorage.getItem(CLARITY_STORAGE_KEY) || '{}')
    expect(storedAfterOff['jm:10001']).toBeUndefined()
    expect(storedAfterOff['copymanga:20002']).toBe('soft')

    // Explicit clearClarity(key) clears targeted entry
    clearClarity('copymanga:20002')
    const storedAfterClear = JSON.parse(localStorage.getItem(CLARITY_STORAGE_KEY) || '{}')
    expect(storedAfterClear['copymanga:20002']).toBeUndefined()
  })

  it('maps stored ai preference to soft via effectiveClarityLevel on unsupported devices without overwriting storage', () => {
    const {
      clarityLevel,
      effectiveClarityLevel,
      setActiveComic,
      setClarityLevel,
      setAiUpscaleSupported,
    } = useZoomClarity()

    // Save 'ai' on a supported PC device
    setAiUpscaleSupported(true)
    setActiveComic('jm:77777')
    setClarityLevel('ai')
    expect(clarityLevel.value).toBe('ai')
    expect(effectiveClarityLevel.value).toBe('ai')

    // Open same comic on unsupported device: effectiveClarityLevel gracefully maps to 'soft' while preserving 'ai' in storage
    setAiUpscaleSupported(false)
    expect(clarityLevel.value).toBe('ai')
    expect(effectiveClarityLevel.value).toBe('soft')
    expect(JSON.parse(localStorage.getItem(CLARITY_STORAGE_KEY) || '{}')['jm:77777']).toBe('ai')

    // Explicitly selecting 'sharp' overrides storage cleanly
    setClarityLevel('sharp')
    expect(clarityLevel.value).toBe('sharp')
    expect(effectiveClarityLevel.value).toBe('sharp')
  })

  it('enforces bounded LRU capacity (max 100 entries) across all active tiers including ai', () => {
    const { setActiveComic, setClarityLevel } = useZoomClarity()

    for (let i = 0; i < MAX_CLARITY_ENTRIES; i++) {
      setActiveComic(`jm:book_${i}`)
      setClarityLevel('soft')
    }

    // Touch book_0 with 'ai' so it becomes most-recently-used before triggering evictions
    setActiveComic('jm:book_0')
    setClarityLevel('ai')

    // Insert 5 new comics beyond cap -> book_1..book_5 should be evicted, book_0 preserved
    for (let i = MAX_CLARITY_ENTRIES; i < MAX_CLARITY_ENTRIES + 5; i++) {
      setActiveComic(`jm:book_${i}`)
      setClarityLevel('sharp')
    }

    const persisted = JSON.parse(localStorage.getItem(CLARITY_STORAGE_KEY) || '{}')
    const keys = Object.keys(persisted)
    expect(keys.length).toBe(MAX_CLARITY_ENTRIES)
    expect(persisted['jm:book_0']).toBe('ai')
    expect(persisted['jm:book_1']).toBeUndefined()
    expect(persisted['jm:book_5']).toBeUndefined()
    expect(persisted[`jm:book_${MAX_CLARITY_ENTRIES + 4}`]).toBe('sharp')
  })

  it('NEVER mutates useReaderSettings OVERRIDES_KEY or detaches global layout inheritance across all 4 tiers', () => {
    const { hasActiveOverride, isInheritingGlobal, applyComicPreferences, clearActiveComic } =
      useReaderSettings()
    const { setActiveComic, setClarityLevel, setAiUpscaleSupported } = useZoomClarity()

    setAiUpscaleSupported(true)
    applyComicPreferences('jm', '88888', ['同人'])
    setActiveComic('jm:88888')

    expect(hasActiveOverride.value).toBe(false)
    expect(isInheritingGlobal.value).toBe(true)
    const overridesBefore = localStorage.getItem(OVERRIDES_KEY)

    // Toggle clarity across all 4 states
    setClarityLevel('soft')
    setClarityLevel('sharp')
    setClarityLevel('ai')
    setClarityLevel('off')
    setClarityLevel('ai')

    // Layout inheritance and OVERRIDES_KEY must be 100% untouched
    expect(hasActiveOverride.value).toBe(false)
    expect(isInheritingGlobal.value).toBe(true)
    expect(localStorage.getItem(OVERRIDES_KEY)).toBe(overridesBefore)

    // Clarity is strictly persisted in its own isolated key
    const clarityStore = JSON.parse(localStorage.getItem(CLARITY_STORAGE_KEY) || '{}')
    expect(clarityStore['jm:88888']).toBe('ai')

    clearActiveComic()
  })

  it('sanitizes malformed values safely to off and preserves valid 4-tier values', () => {
    expect(normalizeClarityLevel('soft')).toBe('soft')
    expect(normalizeClarityLevel('sharp')).toBe('sharp')
    expect(normalizeClarityLevel('ai')).toBe('ai')
    expect(normalizeClarityLevel('ultra')).toBe('off')
    expect(normalizeClarityLevel(null)).toBe('off')
    expect(normalizeClarityLevel(42)).toBe('off')
  })

  it('survives JSON null or non-object payload stored in localStorage without throwing TypeError', async () => {
    const { vi } = await import('vite-plus/test')
    vi.resetModules()
    localStorage.setItem(CLARITY_STORAGE_KEY, 'null')
    try {
      const freshMod = await import('@/composables/useZoomClarity')
      const clarity = freshMod.useZoomClarity()
      clarity.setActiveComic('jm:null-guard')
      expect(clarity.clarityLevel.value).toBe('off')
      expect(() => clarity.clearClarity('jm:null-guard')).not.toThrow()
      clarity.setClarityLevel('soft')
      expect(clarity.clarityLevel.value).toBe('soft')
    } finally {
      localStorage.removeItem(CLARITY_STORAGE_KEY)
      vi.resetModules()
    }
  })

  it('namespaces clarity localStorage by userId, clears on session reset, and skips persisting for unauthenticated or direct: sessions', () => {
    expect(getClarityStorageKey('curator', 'admin', true)).toBe(`${CLARITY_STORAGE_KEY}:curator`)
    expect(getClarityStorageKey('guest:7', 'guest', true)).toBe(`${CLARITY_STORAGE_KEY}:guest:7`)
    expect(getClarityStorageKey('', 'guest', true)).toBe(`${CLARITY_STORAGE_KEY}:guest:anon`)
    expect(getClarityStorageKey('direct:jm:999', 'guest', true)).toBeNull()
    expect(getClarityStorageKey('curator', 'unauthorized', true)).toBeNull()
    expect(getClarityStorageKey('curator', 'admin', false)).toBe(CLARITY_STORAGE_KEY)

    const { authRequired, authenticated, role, userId } = useAuth()
    const { clarityLevel, setActiveComic, setClarityLevel } = useZoomClarity()

    // 1. Curator persists into curator-scoped key only (not global base key)
    authRequired.value = true
    authenticated.value = true
    role.value = 'admin'
    userId.value = 'curator'

    setActiveComic('jm:hidden-secret-1')
    setClarityLevel('sharp')
    expect(clarityLevel.value).toBe('sharp')
    expect(localStorage.getItem(CLARITY_STORAGE_KEY)).toBeNull()
    expect(JSON.parse(localStorage.getItem(`${CLARITY_STORAGE_KEY}:curator`) || '{}')).toEqual({
      'jm:hidden-secret-1': 'sharp',
    })

    // 2. Session reset clears in-memory map immediately without deleting curator's saved bucket
    notifySessionReset()
    setActiveComic('jm:hidden-secret-1')
    expect(clarityLevel.value).toBe('off')
    expect(JSON.parse(localStorage.getItem(`${CLARITY_STORAGE_KEY}:curator`) || '{}')).toEqual({
      'jm:hidden-secret-1': 'sharp',
    })

    // Same-user re-auth re-hydrates curator's saved bucket
    notifyAuthSuccess()
    expect(clarityLevel.value).toBe('sharp')

    // 3. Switching to a guest isolates both reading and writing
    notifySessionReset()
    role.value = 'guest'
    userId.value = 'guest:7'
    setActiveComic('jm:hidden-secret-1')
    expect(clarityLevel.value).toBe('off')
    setClarityLevel('soft')
    expect(JSON.parse(localStorage.getItem(`${CLARITY_STORAGE_KEY}:guest:7`) || '{}')).toEqual({
      'jm:hidden-secret-1': 'soft',
    })
    expect(JSON.parse(localStorage.getItem(`${CLARITY_STORAGE_KEY}:curator`) || '{}')).toEqual({
      'jm:hidden-secret-1': 'sharp',
    })

    // 4. direct: sandbox skips localStorage read & write completely (in-memory only)
    notifySessionReset()
    role.value = 'guest'
    userId.value = 'direct:jm:hidden-secret-1'
    setActiveComic('jm:hidden-secret-1')
    expect(clarityLevel.value).toBe('off')
    setClarityLevel('sharp')
    expect(clarityLevel.value).toBe('sharp')
    expect(localStorage.getItem(`${CLARITY_STORAGE_KEY}:direct:jm:hidden-secret-1`)).toBeNull()
    expect(localStorage.getItem(CLARITY_STORAGE_KEY)).toBeNull()

    // 5. Unauthenticated session skips localStorage read & write completely
    notifySessionReset()
    authenticated.value = false
    role.value = 'unauthorized'
    userId.value = ''
    setActiveComic('jm:unauth-1')
    setClarityLevel('soft')
    expect(localStorage.getItem(CLARITY_STORAGE_KEY)).toBeNull()
  })
})
