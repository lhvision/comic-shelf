import { describe, it, expect } from 'vite-plus/test'
import { ref, nextTick } from 'vue'
import { useReaderHydration, type OrderedGroup } from '@/composables/useReaderHydration'
import type { TargetBubble } from '@/composables/useReaderBubble'

describe('useReaderHydration - Permanent DOM Shell & Hysteresis Hydration Window', () => {
  function createGroups(count: number): OrderedGroup[] {
    return Array.from({ length: count }, (_, i) => ({
      pages: [i + 1],
      index: i,
    }))
  }

  it('hydrates all groups when total group count is within full hydration threshold', () => {
    const groups = ref(createGroups(30))
    const curIdx = ref(0)
    const comicKey = ref('local/test-comic')

    const hydration = useReaderHydration({
      orderedGroups: groups,
      currentGroupIndex: curIdx,
      comicKey,
    })

    // Total 30 <= threshold, all groups should be hydrated
    expect(hydration.isGroupHydrated(0)).toBe(true)
    expect(hydration.isGroupHydrated(15)).toBe(true)
    expect(hydration.isGroupHydrated(29)).toBe(true)
  })

  it('slices active window with forward and backward buffers in large comics (>45 groups)', () => {
    const groups = ref(createGroups(100))
    const curIdx = ref(50)
    const comicKey = ref('local/large-comic')

    const hydration = useReaderHydration({
      orderedGroups: groups,
      currentGroupIndex: curIdx,
      comicKey,
      bufferOverride: { forward: 15, backward: 30 },
    })

    // Current is 50, window is [50 - 30, 50 + 15] = [20, 65]
    expect(hydration.isGroupHydrated(50)).toBe(true) // current
    expect(hydration.isGroupHydrated(65)).toBe(true) // edge of forward
    expect(hydration.isGroupHydrated(20)).toBe(true) // edge of backward

    expect(hydration.isGroupHydrated(66)).toBe(false) // past forward buffer
    expect(hydration.isGroupHydrated(19)).toBe(false) // past backward buffer
    expect(hydration.isGroupHydrated(0)).toBe(false) // far behind
    expect(hydration.isGroupHydrated(99)).toBe(false) // far ahead
  })

  it('always hydrates group containing targetBubble regardless of distance', () => {
    const groups = ref(createGroups(100))
    const curIdx = ref(0)
    const comicKey = ref('local/large-comic')
    const targetBubble = ref<TargetBubble | null>({
      page: 90,
      box: [0.1, 0.2, 0.3, 0.4],
    })

    const hydration = useReaderHydration({
      orderedGroups: groups,
      currentGroupIndex: curIdx,
      comicKey,
      targetBubble,
      bufferOverride: { forward: 15, backward: 30 },
    })

    // Group 89 (page 90) is far outside normal window [0..15]
    expect(hydration.isGroupHydrated(0)).toBe(true)
    expect(hydration.isGroupHydrated(89)).toBe(true) // Target bubble privilege!

    // Intermediate distant groups remain unhydrated
    expect(hydration.isGroupHydrated(50)).toBe(false)
  })

  it('records physical page ratios and provides default ratio for unhydrated placeholders', async () => {
    const groups = ref(createGroups(50))
    const curIdx = ref(0)
    const comicKey = ref('local/test-ratio')

    const hydration = useReaderHydration({
      orderedGroups: groups,
      currentGroupIndex: curIdx,
      comicKey,
    })

    // Initially no ratio is recorded
    expect(hydration.getPageRatio(1)).toBeNull()

    // Page 1 decodes first with ratio '800 / 1200'
    hydration.onPageImageReady(1, '800 / 1200')
    expect(hydration.defaultComicRatio.value).toBe('800 / 1200')
    expect(hydration.getPageRatio(1)).toBe('800 / 1200')

    // Unhydrated page 40 inherits defaultComicRatio
    expect(hydration.getPageRatio(40)).toBe('800 / 1200')

    // Page 2 decodes with a specific ratio (e.g. double spread '1600 / 1200')
    hydration.onPageImageReady(2, '1600 / 1200')
    expect(hydration.getPageRatio(2)).toBe('1600 / 1200')

    // Switching comics resets recorded ratios
    comicKey.value = 'local/another-comic'
    await nextTick()
    expect(hydration.defaultComicRatio.value).toBeNull()
    expect(hydration.getPageRatio(1)).toBeNull()
  })

  it('scales forward/backward buffers by pagesPerView with fast-scroll floors while keeping bufferOverride intact', () => {
    const groups = ref(createGroups(200))
    const curIdx = ref(50)
    const comicKey = ref('local/multi-up-comic')
    const pagesPerView = ref(1)

    const hydration = useReaderHydration({
      orderedGroups: groups,
      currentGroupIndex: curIdx,
      comicKey,
      pagesPerView,
    })

    // Standard tier: ppv=1 -> 15/30 (46 pages), ppv=2 -> 8/15 (48 pages), ppv=4 -> 5/8 (56 pages, min floor 5/8)
    expect(hydration.forwardBuffer.value).toBe(15)
    expect(hydration.backwardBuffer.value).toBe(30)
    expect(hydration.fullHydrationThreshold.value).toBe(45)

    pagesPerView.value = 2
    expect(hydration.forwardBuffer.value).toBe(8)
    expect(hydration.backwardBuffer.value).toBe(15)
    expect(hydration.fullHydrationThreshold.value).toBe(23)
    expect(hydration.isGroupHydrated(58)).toBe(true)
    expect(hydration.isGroupHydrated(59)).toBe(false)
    expect(hydration.isGroupHydrated(35)).toBe(true)
    expect(hydration.isGroupHydrated(34)).toBe(false)

    pagesPerView.value = 4
    expect(hydration.forwardBuffer.value).toBe(5)
    expect(hydration.backwardBuffer.value).toBe(8)
    expect(hydration.fullHydrationThreshold.value).toBe(13)
    expect(hydration.isGroupHydrated(55)).toBe(true)
    expect(hydration.isGroupHydrated(56)).toBe(false)
    expect(hydration.isGroupHydrated(42)).toBe(true)
    expect(hydration.isGroupHydrated(41)).toBe(false)

    // Explicit bufferOverride (e.g. ReaderFilmstrip ±12) must remain untouched regardless of pagesPerView
    const filmstripHydration = useReaderHydration({
      orderedGroups: groups,
      currentGroupIndex: curIdx,
      comicKey,
      pagesPerView,
      bufferOverride: { forward: 12, backward: 12 },
    })
    expect(filmstripHydration.forwardBuffer.value).toBe(12)
    expect(filmstripHydration.backwardBuffer.value).toBe(12)
  })

  it('applies constrained/reducedData floors (3/4) when scaling multi-up hydration window', () => {
    const originalDpr = window.devicePixelRatio
    Object.defineProperty(window, 'devicePixelRatio', { value: 3, configurable: true })

    try {
      const groups = ref(createGroups(200))
      const curIdx = ref(50)
      const comicKey = ref('local/constrained-multi-up')
      const pagesPerView = ref(1)

      const hydration = useReaderHydration({
        orderedGroups: groups,
        currentGroupIndex: curIdx,
        comicKey,
        pagesPerView,
      })

      // High DPR constrained tier: ppv=1 -> 8/15, ppv=2 -> 4/8, ppv=4 -> 3/4 (floor)
      expect(hydration.forwardBuffer.value).toBe(8)
      expect(hydration.backwardBuffer.value).toBe(15)

      pagesPerView.value = 2
      expect(hydration.forwardBuffer.value).toBe(4)
      expect(hydration.backwardBuffer.value).toBe(8)

      pagesPerView.value = 4
      expect(hydration.forwardBuffer.value).toBe(3)
      expect(hydration.backwardBuffer.value).toBe(4)
    } finally {
      Object.defineProperty(window, 'devicePixelRatio', { value: originalDpr, configurable: true })
    }
  })
})
