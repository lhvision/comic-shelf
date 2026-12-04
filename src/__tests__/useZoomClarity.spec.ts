import { beforeEach, describe, expect, it } from 'vite-plus/test'
import {
  CLARITY_OPTIONS,
  CLARITY_STORAGE_KEY,
  LOW_RES_WIDTH_THRESHOLD,
  MAX_CLARITY_ENTRIES,
  isLowResPageWidth,
  makeClarityComicKey,
  normalizeClarityLevel,
  useZoomClarity,
} from '@/composables/useZoomClarity'
import { OVERRIDES_KEY, SETTINGS_KEY, useReaderSettings } from '@/composables/useReaderSettings'

describe('useZoomClarity composable', () => {
  beforeEach(() => {
    localStorage.removeItem(CLARITY_STORAGE_KEY)
    localStorage.removeItem(OVERRIDES_KEY)
    localStorage.removeItem(SETTINGS_KEY)
    const { setActiveComic, clearClarity } = useZoomClarity()
    setActiveComic(null)
    clearClarity()
    const { clearActiveComic, reset } = useReaderSettings()
    clearActiveComic()
    reset()
  })

  it('defaults to off globally and exposes canonical threshold and options', () => {
    const { activeComicKey, clarityLevel, isClarityEnabled } = useZoomClarity()

    expect(activeComicKey.value).toBeNull()
    expect(clarityLevel.value).toBe('off')
    expect(isClarityEnabled.value).toBe(false)
    expect(LOW_RES_WIDTH_THRESHOLD).toBe(900)
    expect(CLARITY_OPTIONS.map((item) => item.value)).toEqual(['off', 'soft', 'sharp'])
    expect(isLowResPageWidth(900)).toBe(true)
    expect(isLowResPageWidth(650)).toBe(true)
    expect(isLowResPageWidth(901)).toBe(false)
    expect(isLowResPageWidth(0)).toBe(false)
    expect(isLowResPageWidth(null)).toBe(false)
    expect(isLowResPageWidth(Number.NaN)).toBe(false)
    expect(makeClarityComicKey('jm', '12345')).toBe('jm:12345')
    expect(makeClarityComicKey('', '12345')).toBeNull()
  })

  it('persists per-comic clarity levels independently and supports cycling and clearing', () => {
    const {
      activeComicKey,
      clarityLevel,
      isClarityEnabled,
      setActiveComic,
      setClarityLevel,
      cycleClarity,
      clearClarity,
    } = useZoomClarity()

    setActiveComic('jm:10001')
    expect(activeComicKey.value).toBe('jm:10001')
    expect(clarityLevel.value).toBe('off')

    expect(cycleClarity()).toBe('soft')
    expect(clarityLevel.value).toBe('soft')
    expect(isClarityEnabled.value).toBe(true)

    expect(cycleClarity()).toBe('sharp')
    expect(clarityLevel.value).toBe('sharp')

    // Switch to another comic: unaffected, defaults to off
    setActiveComic('copymanga:20002')
    expect(clarityLevel.value).toBe('off')
    setClarityLevel('soft')
    expect(clarityLevel.value).toBe('soft')

    // Return to first comic: retains 'sharp'
    setActiveComic('jm:10001')
    expect(clarityLevel.value).toBe('sharp')

    // Cycling from 'sharp' returns to 'off' and deletes key from storage
    expect(cycleClarity()).toBe('off')
    expect(clarityLevel.value).toBe('off')
    const storedAfterOff = JSON.parse(localStorage.getItem(CLARITY_STORAGE_KEY) || '{}')
    expect(storedAfterOff['jm:10001']).toBeUndefined()
    expect(storedAfterOff['copymanga:20002']).toBe('soft')

    // Explicit clearClarity(key) clears targeted entry
    clearClarity('copymanga:20002')
    const storedAfterClear = JSON.parse(localStorage.getItem(CLARITY_STORAGE_KEY) || '{}')
    expect(storedAfterClear['copymanga:20002']).toBeUndefined()
  })

  it('enforces bounded LRU capacity (max 100 entries) and refreshes recency on update', () => {
    const { setActiveComic, setClarityLevel } = useZoomClarity()

    for (let i = 0; i < MAX_CLARITY_ENTRIES; i++) {
      setActiveComic(`jm:book_${i}`)
      setClarityLevel('soft')
    }

    // Touch book_0 so it becomes most-recently-used before triggering evictions
    setActiveComic('jm:book_0')
    setClarityLevel('sharp')

    // Insert 5 new comics beyond cap -> book_1..book_5 should be evicted, book_0 preserved
    for (let i = MAX_CLARITY_ENTRIES; i < MAX_CLARITY_ENTRIES + 5; i++) {
      setActiveComic(`jm:book_${i}`)
      setClarityLevel('soft')
    }

    const persisted = JSON.parse(localStorage.getItem(CLARITY_STORAGE_KEY) || '{}')
    const keys = Object.keys(persisted)
    expect(keys.length).toBe(MAX_CLARITY_ENTRIES)
    expect(persisted['jm:book_0']).toBe('sharp')
    expect(persisted['jm:book_1']).toBeUndefined()
    expect(persisted['jm:book_5']).toBeUndefined()
    expect(persisted[`jm:book_${MAX_CLARITY_ENTRIES + 4}`]).toBe('soft')
  })

  it('NEVER mutates useReaderSettings OVERRIDES_KEY or detaches global layout inheritance', () => {
    const { hasActiveOverride, isInheritingGlobal, applyComicPreferences, clearActiveComic } =
      useReaderSettings()
    const { setActiveComic, setClarityLevel, cycleClarity } = useZoomClarity()

    applyComicPreferences('jm', '88888', ['同人'])
    setActiveComic('jm:88888')

    expect(hasActiveOverride.value).toBe(false)
    expect(isInheritingGlobal.value).toBe(true)
    const overridesBefore = localStorage.getItem(OVERRIDES_KEY)

    // Toggle clarity across all states
    setClarityLevel('soft')
    setClarityLevel('sharp')
    cycleClarity()
    setClarityLevel('soft')

    // Layout inheritance and OVERRIDES_KEY must be 100% untouched
    expect(hasActiveOverride.value).toBe(false)
    expect(isInheritingGlobal.value).toBe(true)
    expect(localStorage.getItem(OVERRIDES_KEY)).toBe(overridesBefore)

    // Clarity is strictly persisted in its own isolated key
    const clarityStore = JSON.parse(localStorage.getItem(CLARITY_STORAGE_KEY) || '{}')
    expect(clarityStore['jm:88888']).toBe('soft')

    clearActiveComic()
  })

  it('sanitizes malformed values safely to off', () => {
    expect(normalizeClarityLevel('soft')).toBe('soft')
    expect(normalizeClarityLevel('sharp')).toBe('sharp')
    expect(normalizeClarityLevel('ultra')).toBe('off')
    expect(normalizeClarityLevel(null)).toBe('off')
    expect(normalizeClarityLevel(42)).toBe('off')
  })
})
