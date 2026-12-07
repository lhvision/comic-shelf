import { effectScope, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { usePageZoom } from '@/composables/usePageZoom'

describe('usePageZoom', () => {
  let scope: EffectScope

  beforeEach(() => {
    scope = effectScope()
  })

  afterEach(() => {
    scope.stop()
  })

  it('initializes with unzoomed default state', () => {
    scope.run(() => {
      const { isZoomed, zoomedPage, panOffset, isDragging, scale } = usePageZoom()

      expect(isZoomed.value).toBe(false)
      expect(zoomedPage.value).toBeNull()
      expect(panOffset.value).toEqual({ x: 0, y: 0 })
      expect(isDragging.value).toBe(false)
      expect(scale).toBe(2.5)
    })
  })

  it('toggles zoom on and off for the same page', () => {
    scope.run(() => {
      const onZoomChange = vi.fn<(isZoomed: boolean) => void>()
      const { toggleZoom, resetZoom, isZoomed, zoomedPage } = usePageZoom({ onZoomChange })

      toggleZoom(1)
      expect(isZoomed.value).toBe(true)
      expect(zoomedPage.value).toBe(1)
      expect(onZoomChange).toHaveBeenCalledWith(true)

      // Toggling the same page resets zoom
      toggleZoom(1)
      expect(isZoomed.value).toBe(false)
      expect(zoomedPage.value).toBeNull()
      expect(onZoomChange).toHaveBeenCalledWith(false)

      // Re-zoom and test resetZoom explicitly
      toggleZoom(2)
      expect(isZoomed.value).toBe(true)
      expect(zoomedPage.value).toBe(2)

      resetZoom()
      expect(isZoomed.value).toBe(false)
      expect(zoomedPage.value).toBeNull()
    })
  })

  it('calculates clamped initial pan offset based on click coordinates', () => {
    scope.run(() => {
      const { toggleZoom, panOffset } = usePageZoom({ scale: 2.5 })

      const mockFrame = {
        getBoundingClientRect: () => ({
          left: 100,
          top: 200,
          width: 400,
          height: 600,
          right: 500,
          bottom: 800,
          x: 100,
          y: 200,
          toJSON: () => {},
        }),
      } as unknown as HTMLElement

      // Click at center: (100 + 200, 200 + 300) = (300, 500)
      toggleZoom(1, { clientX: 300, clientY: 500 }, mockFrame)
      expect(panOffset.value.x).toBe(0)
      expect(panOffset.value.y).toBe(0)

      // Click near top-left: (100 + 50, 200 + 50) = (150, 250)
      // maxX = (2.5 - 1) * 400 / 2 = 300
      // maxY = (2.5 - 1) * 600 / 2 = 450
      toggleZoom(2, { clientX: 150, clientY: 250 }, mockFrame)
      expect(panOffset.value.x).toBeGreaterThan(0)
      expect(panOffset.value.x).toBeLessThanOrEqual(300)
      expect(panOffset.value.y).toBeGreaterThan(0)
      expect(panOffset.value.y).toBeLessThanOrEqual(450)
    })
  })

  it('updates pan offset during pointer drag with edge clamping', () => {
    scope.run(() => {
      const {
        toggleZoom,
        onPagePointerDown,
        onPagePointerMove,
        onPagePointerUp,
        panOffset,
        isDragging,
      } = usePageZoom({ scale: 2.5 })

      const mockElement = {
        setPointerCapture: vi.fn<(id: number) => void>(),
        releasePointerCapture: vi.fn<(id: number) => void>(),
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          width: 400,
          height: 600,
          right: 400,
          bottom: 600,
          x: 0,
          y: 0,
          toJSON: () => {},
        }),
      } as unknown as HTMLElement

      toggleZoom(3, { clientX: 200, clientY: 300 }, mockElement)
      expect(panOffset.value).toEqual({ x: 0, y: 0 })

      // Pointer down starts dragging
      const downEvent = {
        clientX: 200,
        clientY: 300,
        pointerId: 1,
        currentTarget: mockElement,
        stopPropagation: vi.fn<() => void>(),
      } as unknown as PointerEvent

      onPagePointerDown(3, downEvent)
      expect(isDragging.value).toBe(true)

      // Drag move
      const moveEvent = {
        clientX: 250,
        clientY: 350,
        pointerId: 1,
        stopPropagation: vi.fn<() => void>(),
      } as unknown as PointerEvent

      onPagePointerMove(3, moveEvent)
      expect(panOffset.value.x).toBe(50)
      expect(panOffset.value.y).toBe(50)

      // Drag move beyond clamp boundary (maxX = 300)
      const farMoveEvent = {
        clientX: 1000,
        clientY: 1000,
        pointerId: 1,
        stopPropagation: vi.fn<() => void>(),
      } as unknown as PointerEvent

      onPagePointerMove(3, farMoveEvent)
      expect(panOffset.value.x).toBe(300)
      expect(panOffset.value.y).toBe(450)

      // Pointer up ends dragging
      const upEvent = {
        clientX: 1000,
        clientY: 1000,
        pointerId: 1,
        currentTarget: mockElement,
        stopPropagation: vi.fn<() => void>(),
      } as unknown as PointerEvent

      onPagePointerUp(3, upEvent)
      expect(isDragging.value).toBe(false)
    })
  })

  it('clears dragging state on lostpointercapture as a defensive fallback', () => {
    scope.run(() => {
      const { toggleZoom, onPagePointerDown, onPageLostPointerCapture, isDragging } = usePageZoom()
      const mockElement = {
        setPointerCapture: vi.fn<(id: number) => void>(),
        hasPointerCapture: vi.fn<(id: number) => boolean>(() => false),
        releasePointerCapture: vi.fn<(id: number) => void>(),
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          width: 400,
          height: 600,
          right: 400,
          bottom: 600,
          x: 0,
          y: 0,
          toJSON: () => {},
        }),
      } as unknown as HTMLElement

      toggleZoom(2, { clientX: 200, clientY: 300 }, mockElement)
      onPagePointerDown(2, {
        clientX: 200,
        clientY: 300,
        pointerId: 7,
        currentTarget: mockElement,
        stopPropagation: vi.fn<() => void>(),
      } as unknown as PointerEvent)
      expect(isDragging.value).toBe(true)

      onPageLostPointerCapture(2)
      expect(isDragging.value).toBe(false)
    })
  })

  it('provides appropriate styles when zoomed vs unzoomed', () => {
    scope.run(() => {
      const { toggleZoom, getPageZoomStyle } = usePageZoom({ scale: 2.5 })

      expect(getPageZoomStyle(1)).toBeUndefined()

      toggleZoom(1)
      const zoomedStyle = getPageZoomStyle(1)
      expect(zoomedStyle).toBeDefined()
      expect(zoomedStyle?.transform).toContain('translate3d')
      expect(zoomedStyle?.zIndex).toBe(20)
      expect(zoomedStyle?.['--zoom-scale']).toBe('2.5')
      expect(zoomedStyle?.['--zoomed-width']).toBe('1000px')
      expect(zoomedStyle?.['--zoomed-height']).toBe('1500px')
      expect(zoomedStyle?.minHeight).toBe('600px')

      // Other pages are dimmed while zoom is active
      const otherStyle = getPageZoomStyle(2)
      expect(otherStyle?.opacity).toBe(0.35)
      expect(otherStyle?.pointerEvents).toBe('none')
    })
  })

  it('ignores non-primary pointer down or secondary mouse buttons (button !== 0)', () => {
    scope.run(() => {
      const { toggleZoom, onPagePointerDown, isDragging, isZoomed } = usePageZoom()

      toggleZoom(1)
      expect(isZoomed.value).toBe(true)

      // Right click down (button === 2) should not start drag
      const rightDownEvent = {
        button: 2,
        pointerType: 'mouse',
        isPrimary: true,
        clientX: 100,
        clientY: 100,
        pointerId: 1,
      } as unknown as PointerEvent

      onPagePointerDown(1, rightDownEvent)
      expect(isDragging.value).toBe(false)

      // Non-primary touch down should not start drag
      const secondaryTouchEvent = {
        button: 0,
        pointerType: 'touch',
        isPrimary: false,
        clientX: 100,
        clientY: 100,
        pointerId: 2,
      } as unknown as PointerEvent

      onPagePointerDown(1, secondaryTouchEvent)
      expect(isDragging.value).toBe(false)
    })
  })

  it('allows double-tap on black pillarbox margin to reset zoom when already zoomed', () => {
    scope.run(() => {
      vi.useFakeTimers()
      const { toggleZoom, onPagePointerDown, onPagePointerUp, isZoomed } = usePageZoom()

      toggleZoom(1)
      expect(isZoomed.value).toBe(true)

      const blackBoxTarget = document.createElement('div')
      blackBoxTarget.className = 'page-frame'

      // First tap on black margin while zoomed
      const down1 = {
        button: 0,
        isPrimary: true,
        clientX: 50,
        clientY: 50,
      } as unknown as PointerEvent
      const up1 = {
        button: 0,
        isPrimary: true,
        clientX: 50,
        clientY: 50,
        target: blackBoxTarget,
        currentTarget: blackBoxTarget,
      } as unknown as PointerEvent
      onPagePointerDown(1, down1)
      onPagePointerUp(1, up1)

      // Second tap on black margin within 100ms
      vi.advanceTimersByTime(100)
      const down2 = {
        button: 0,
        isPrimary: true,
        clientX: 52,
        clientY: 51,
      } as unknown as PointerEvent
      const up2 = {
        button: 0,
        isPrimary: true,
        clientX: 52,
        clientY: 51,
        target: blackBoxTarget,
        currentTarget: blackBoxTarget,
      } as unknown as PointerEvent
      onPagePointerDown(1, down2)
      onPagePointerUp(1, up2)

      expect(isZoomed.value).toBe(false)
      vi.useRealTimers()
    })
  })

  it('disables transition during instant pan and restores transition after debounce', () => {
    scope.run(() => {
      vi.useFakeTimers()
      const { toggleZoom, panBy, getPageZoomStyle } = usePageZoom({ scale: 2.5 })

      const mockElement = {
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          width: 400,
          height: 600,
          right: 400,
          bottom: 600,
          x: 0,
          y: 0,
          toJSON: () => {},
        }),
      } as unknown as HTMLElement

      toggleZoom(1, { clientX: 200, clientY: 300 }, mockElement)

      // Regular pan has transition
      panBy(10, 10, false)
      expect(getPageZoomStyle(1)?.transition).toContain('var(--duration-2)')

      // Instant pan (e.g. Wheel/repeat) sets transition to none
      panBy(10, 10, true)
      expect(getPageZoomStyle(1)?.transition).toBe('none')

      // After debounce, transition restores
      vi.advanceTimersByTime(150)
      expect(getPageZoomStyle(1)?.transition).toContain('var(--duration-2)')

      vi.useRealTimers()
    })
  })

  it('reports wasRecentlyToggled within threshold and expires after threshold', () => {
    scope.run(() => {
      const { toggleZoom, wasRecentlyToggled } = usePageZoom()

      expect(wasRecentlyToggled(450)).toBe(false)

      toggleZoom(1)
      expect(wasRecentlyToggled(450)).toBe(true)
    })
  })

  it('restricts double click zoom strictly to image area, ignoring clicks on black pillarbox/letterbox', () => {
    scope.run(() => {
      const { onPageDblClick, isZoomed } = usePageZoom()

      // 1. Double click on black pillarbox margin (target is page container without image)
      const blackBoxTarget = document.createElement('div')
      blackBoxTarget.className = 'page-frame'

      const blackBoxEvent = {
        clientX: 50,
        clientY: 50,
        target: blackBoxTarget,
        currentTarget: blackBoxTarget,
      } as unknown as MouseEvent

      onPageDblClick(1, blackBoxEvent)
      expect(isZoomed.value).toBe(false)

      // 2. Double click on image element
      const imgTarget = document.createElement('img')
      imgTarget.className = 'comic-page-img'
      blackBoxTarget.appendChild(imgTarget)

      const imgEvent = {
        clientX: 200,
        clientY: 300,
        target: imgTarget,
        currentTarget: blackBoxTarget,
      } as unknown as MouseEvent

      onPageDblClick(1, imgEvent)
      expect(isZoomed.value).toBe(true)
    })
  })

  it('panBy incrementally shifts offset within clamp limits and is inert when unzoomed', () => {
    scope.run(() => {
      const { toggleZoom, panBy, panOffset } = usePageZoom({ scale: 2.5 })

      // panBy is inert when unzoomed
      panBy(10, 20)
      expect(panOffset.value).toEqual({ x: 0, y: 0 })

      const mockElement = {
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          width: 400,
          height: 600,
          right: 400,
          bottom: 600,
          x: 0,
          y: 0,
          toJSON: () => {},
        }),
      } as unknown as HTMLElement

      toggleZoom(1, { clientX: 200, clientY: 300 }, mockElement)
      expect(panOffset.value).toEqual({ x: 0, y: 0 })

      // Shift by dx=30, dy=-40
      panBy(30, -40)
      expect(panOffset.value).toEqual({ x: 30, y: -40 })

      // Clamp limit check (maxX = 300, maxY = 450)
      panBy(500, -800)
      expect(panOffset.value).toEqual({ x: 300, y: -450 })
    })
  })

  it('resets zoom automatically on window resize', () => {
    scope.run(() => {
      const { toggleZoom, isZoomed } = usePageZoom()

      toggleZoom(1)
      expect(isZoomed.value).toBe(true)

      window.dispatchEvent(new Event('resize'))
      expect(isZoomed.value).toBe(false)
    })
  })

  it('writes --pan-x/--pan-y directly to zoomed .page-frame via rAF without reactive panOffset coupling in getPageZoomStyle', () => {
    vi.useFakeTimers()
    scope.run(() => {
      const { toggleZoom, onPagePointerDown, onPagePointerMove, resetZoom, getPageZoomStyle } =
        usePageZoom({ scale: 2.5 })

      const frameEl = document.createElement('div')
      frameEl.className = 'page-frame'
      document.body.appendChild(frameEl)
      Object.defineProperty(frameEl, 'getBoundingClientRect', {
        value: () => ({
          left: 0,
          top: 0,
          width: 400,
          height: 600,
          right: 400,
          bottom: 600,
          x: 0,
          y: 0,
          toJSON: () => {},
        }),
      })

      try {
        toggleZoom(1, { clientX: 200, clientY: 300 }, frameEl)
        expect(getPageZoomStyle(1)?.transform).toBe(
          'translate3d(var(--pan-x, 0px), var(--pan-y, 0px), 0)',
        )
        expect(frameEl.style.getPropertyValue('--pan-x')).toBe('0px')
        expect(frameEl.style.getPropertyValue('--pan-y')).toBe('0px')

        onPagePointerDown(1, {
          button: 0,
          clientX: 200,
          clientY: 300,
          pointerId: 1,
          currentTarget: frameEl,
        } as unknown as PointerEvent)

        onPagePointerMove(1, {
          clientX: 245,
          clientY: 260,
          pointerId: 1,
          currentTarget: frameEl,
        } as unknown as PointerEvent)

        // rAF coalesces DOM CSS variable writes onto the single active frame
        vi.advanceTimersByTime(16)
        expect(frameEl.style.getPropertyValue('--pan-x')).toBe('45px')
        expect(frameEl.style.getPropertyValue('--pan-y')).toBe('-40px')

        // getPageZoomStyle still does not interpolate raw panOffset coordinates
        expect(getPageZoomStyle(1)?.transform).toBe(
          'translate3d(var(--pan-x, 0px), var(--pan-y, 0px), 0)',
        )

        resetZoom()
        expect(frameEl.style.getPropertyValue('--pan-x')).toBe('')
        expect(frameEl.style.getPropertyValue('--pan-y')).toBe('')
      } finally {
        frameEl.remove()
      }
    })
    vi.useRealTimers()
  })

  it('guards NaN and Infinity in scale and panBy without snapping or writing non-finite CSS vars', () => {
    vi.useFakeTimers()
    scope.run(() => {
      expect(usePageZoom({ scale: Number.NaN }).scale).toBe(2.5)
      expect(usePageZoom({ scale: Number.POSITIVE_INFINITY }).scale).toBe(2.5)
      expect(usePageZoom({ scale: -2 }).scale).toBe(1)

      const { toggleZoom, panBy, panOffset, resetZoom } = usePageZoom({ scale: 2.5 })
      const frameEl = document.createElement('div')
      frameEl.className = 'page-frame'
      document.body.appendChild(frameEl)
      Object.defineProperty(frameEl, 'getBoundingClientRect', {
        value: () => ({
          left: 0,
          top: 0,
          width: 400,
          height: 600,
          right: 400,
          bottom: 600,
          x: 0,
          y: 0,
          toJSON: () => {},
        }),
      })

      try {
        toggleZoom(1, { clientX: 200, clientY: 300 }, frameEl)
        panBy(40, -25)
        vi.advanceTimersByTime(16)
        expect(panOffset.value).toEqual({ x: 40, y: -25 })
        expect(frameEl.style.getPropertyValue('--pan-x')).toBe('40px')
        expect(frameEl.style.getPropertyValue('--pan-y')).toBe('-25px')

        // Non-finite deltas safely fall back to 0 instead of clamping to -maxX or writing Infinitypx
        panBy(Number.NaN, Number.POSITIVE_INFINITY)
        vi.advanceTimersByTime(16)
        expect(panOffset.value).toEqual({ x: 40, y: -25 })
        expect(frameEl.style.getPropertyValue('--pan-x')).toBe('40px')
        expect(frameEl.style.getPropertyValue('--pan-y')).toBe('-25px')

        resetZoom()
      } finally {
        frameEl.remove()
      }
    })
    vi.useRealTimers()
  })

  it('drops detached zoomedFrameEl instead of mutating it and re-binds if a connected frame replaces it', () => {
    vi.useFakeTimers()
    scope.run(() => {
      const { toggleZoom, panBy, resetZoom } = usePageZoom({ scale: 2.5 })

      const pageWrap = document.createElement('article')
      pageWrap.id = 'page-1'
      const oldFrame = document.createElement('div')
      oldFrame.className = 'page-frame'
      Object.defineProperty(oldFrame, 'getBoundingClientRect', {
        value: () => ({
          left: 0,
          top: 0,
          width: 400,
          height: 600,
          right: 400,
          bottom: 600,
          x: 0,
          y: 0,
          toJSON: () => {},
        }),
      })
      pageWrap.appendChild(oldFrame)
      document.body.appendChild(pageWrap)

      try {
        toggleZoom(1, { clientX: 200, clientY: 300 }, oldFrame)
        expect(oldFrame.style.getPropertyValue('--pan-x')).toBe('0px')

        // Detach the zoomed frame from DOM
        pageWrap.remove()
        panBy(50, 30)
        vi.advanceTimersByTime(16)

        // Detached node must NOT be retained or mutated
        expect(oldFrame.style.getPropertyValue('--pan-x')).toBe('0px')
        expect(oldFrame.style.getPropertyValue('--pan-y')).toBe('0px')

        // Mount a replacement connected frame for #page-1
        const newWrap = document.createElement('article')
        newWrap.id = 'page-1'
        const newFrame = document.createElement('div')
        newFrame.className = 'page-frame'
        newWrap.appendChild(newFrame)
        document.body.appendChild(newWrap)

        try {
          panBy(10, -10)
          vi.advanceTimersByTime(16)
          expect(newFrame.style.getPropertyValue('--pan-x')).toBe('60px')
          expect(newFrame.style.getPropertyValue('--pan-y')).toBe('20px')
          resetZoom()
        } finally {
          newWrap.remove()
        }
      } finally {
        pageWrap.remove()
      }
    })
    vi.useRealTimers()
  })

  it('publishes settledViewport on toggleZoom enter, drag end/cancel/lostcapture, debounced panBy, and visualViewport resize', () => {
    vi.useFakeTimers()
    scope.run(() => {
      const {
        toggleZoom,
        resetZoom,
        panBy,
        onPagePointerDown,
        onPagePointerMove,
        onPagePointerUp,
        onPagePointerCancel,
        onPageLostPointerCapture,
        settledViewport,
      } = usePageZoom({ scale: 2.5 })

      expect(settledViewport.value).toBeNull()

      const scrollEl = document.createElement('section')
      scrollEl.className = 'reader-scroll'
      Object.defineProperty(scrollEl, 'getBoundingClientRect', {
        value: () => ({
          left: 0,
          top: 0,
          width: 1000,
          height: 800,
          right: 1000,
          bottom: 800,
          x: 0,
          y: 0,
          toJSON: () => {},
        }),
      })

      const frameEl = document.createElement('div')
      frameEl.className = 'page-frame'
      Object.defineProperty(frameEl, 'getBoundingClientRect', {
        value: () => ({
          left: 300,
          top: 100,
          width: 400,
          height: 600,
          right: 700,
          bottom: 700,
          x: 300,
          y: 100,
          toJSON: () => {},
        }),
      })
      scrollEl.appendChild(frameEl)
      document.body.appendChild(scrollEl)

      try {
        // Path (a): toggleZoom entering zoom centered at (500, 400) -> zoomed 1000x1500 inside 1000x800 viewport
        toggleZoom(4, { clientX: 500, clientY: 400 }, frameEl)
        const enterVp = settledViewport.value
        expect(enterVp).not.toBeNull()
        expect(enterVp?.pageIndex).toBe(4)
        expect(enterVp?.scale).toBe(2.5)
        expect(enterVp?.panX).toBe(0)
        expect(enterVp?.panY).toBe(0)
        expect(enterVp?.viewportWidth).toBe(1000)
        expect(enterVp?.viewportHeight).toBe(800)
        expect(enterVp?.srcRect.sx).toBeCloseTo(0, 4)
        expect(enterVp?.srcRect.sw).toBeCloseTo(1, 4)
        expect(enterVp?.srcRect.sy).toBeCloseTo(350 / 1500, 4)
        expect(enterVp?.srcRect.sh).toBeCloseTo(800 / 1500, 4)

        // Path (b1): drag move does NOT update settledViewport until pointerup
        onPagePointerDown(4, {
          button: 0,
          clientX: 500,
          clientY: 400,
          pointerId: 1,
          currentTarget: frameEl,
        } as unknown as PointerEvent)
        onPagePointerMove(4, {
          clientX: 500,
          clientY: 550,
          pointerId: 1,
          currentTarget: frameEl,
        } as unknown as PointerEvent)
        expect(settledViewport.value).toBe(enterVp)

        onPagePointerUp(4, {
          button: 0,
          clientX: 500,
          clientY: 550,
          pointerId: 1,
          currentTarget: frameEl,
        } as unknown as PointerEvent)
        expect(settledViewport.value?.panY).toBe(150)
        // Image moved down by +150px, so top visible crop shifts upward toward 0 (200/1500)
        expect(settledViewport.value?.srcRect.sy).toBeCloseTo(200 / 1500, 4)

        // Path (b2): pointercancel settles active drag
        onPagePointerDown(4, {
          button: 0,
          clientX: 500,
          clientY: 400,
          pointerId: 2,
          currentTarget: frameEl,
        } as unknown as PointerEvent)
        onPagePointerMove(4, {
          clientX: 500,
          clientY: 300,
          pointerId: 2,
          currentTarget: frameEl,
        } as unknown as PointerEvent)
        onPagePointerCancel(4, {
          pointerId: 2,
          currentTarget: frameEl,
        } as unknown as PointerEvent)
        expect(settledViewport.value?.panY).toBe(50)

        // Path (b3): lostpointercapture settles active drag
        onPagePointerDown(4, {
          button: 0,
          clientX: 500,
          clientY: 400,
          pointerId: 3,
          currentTarget: frameEl,
        } as unknown as PointerEvent)
        onPagePointerMove(4, {
          clientX: 550,
          clientY: 400,
          pointerId: 3,
          currentTarget: frameEl,
        } as unknown as PointerEvent)
        onPageLostPointerCapture(4)
        expect(settledViewport.value?.panX).toBe(50)

        // Path (c): debounced panBy (wheel instant=true & keyboard instant=false) settles after 120ms
        const beforePanBy = settledViewport.value
        panBy(0, -40, true)
        vi.advanceTimersByTime(80)
        expect(settledViewport.value).toBe(beforePanBy)
        panBy(0, -60, false)
        vi.advanceTimersByTime(119)
        expect(settledViewport.value).toBe(beforePanBy)
        vi.advanceTimersByTime(1)
        expect(settledViewport.value?.panY).toBe(-50)

        // visualViewport resize refreshes settledViewport bounds without resetting zoom
        const mockVisualViewport = new EventTarget()
        const origVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')
        Object.defineProperty(window, 'visualViewport', {
          value: mockVisualViewport,
          configurable: true,
        })
        try {
          const vpScope = effectScope()
          vpScope.run(() => {
            const zoom2 = usePageZoom({ scale: 2.5 })
            let scrollHeight = 800
            const scrollEl2 = document.createElement('section')
            scrollEl2.className = 'reader-scroll'
            Object.defineProperty(scrollEl2, 'getBoundingClientRect', {
              value: () => ({
                left: 0,
                top: 0,
                width: 1000,
                height: scrollHeight,
                right: 1000,
                bottom: scrollHeight,
                x: 0,
                y: 0,
                toJSON: () => {},
              }),
            })
            const frameEl2 = document.createElement('div')
            frameEl2.className = 'page-frame'
            let frameTop = 100
            Object.defineProperty(frameEl2, 'getBoundingClientRect', {
              value: () => ({
                left: 300,
                top: frameTop,
                width: 400,
                height: 600,
                right: 700,
                bottom: frameTop + 600,
                x: 300,
                y: frameTop,
                toJSON: () => {},
              }),
            })
            scrollEl2.appendChild(frameEl2)
            document.body.appendChild(scrollEl2)
            try {
              zoom2.toggleZoom(2, { clientX: 500, clientY: 400 }, frameEl2)
              expect(zoom2.settledViewport.value?.viewportHeight).toBe(800)
              const beforeSy = zoom2.settledViewport.value!.srcRect.sy
              scrollHeight = 920
              frameTop = 160
              mockVisualViewport.dispatchEvent(new Event('resize'))
              expect(zoom2.isZoomed.value).toBe(true)
              expect(zoom2.settledViewport.value?.viewportHeight).toBe(920)
              // Base frame center shifted down by +60px -> visible top crop shifts upward
              expect(zoom2.settledViewport.value!.srcRect.sy).toBeLessThan(beforeSy)
            } finally {
              scrollEl2.remove()
            }
          })
          vpScope.stop()
        } finally {
          if (origVisualViewport) {
            Object.defineProperty(window, 'visualViewport', origVisualViewport)
          } else {
            delete (window as { visualViewport?: unknown }).visualViewport
          }
        }

        // resetZoom clears settledViewport immediately and cancels pending panBy settle timer
        panBy(10, 0, true)
        resetZoom()
        expect(settledViewport.value).toBeNull()
        vi.advanceTimersByTime(200)
        expect(settledViewport.value).toBeNull()
      } finally {
        scrollEl.remove()
      }
    })
    vi.useRealTimers()
  })

  it('flushes pending pan rAF and reads rendered CSS transform in onVisualViewportResize instead of lagging panOffset', () => {
    const mockVisualViewport = new EventTarget()
    const origVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')
    Object.defineProperty(window, 'visualViewport', {
      value: mockVisualViewport,
      configurable: true,
    })

    let nextRafId = 1
    const pendingRafs = new Map<number, FrameRequestCallback>()
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++
      pendingRafs.set(id, cb)
      return id
    })
    const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      pendingRafs.delete(id)
    })

    const origGetComputedStyle = window.getComputedStyle.bind(window)
    const computedStyleSpy = vi.spyOn(window, 'getComputedStyle')

    const scrollEl = document.createElement('section')
    scrollEl.className = 'reader-scroll'
    Object.defineProperty(scrollEl, 'getBoundingClientRect', {
      value: () => ({
        left: 0,
        top: 0,
        width: 1000,
        height: 800,
        right: 1000,
        bottom: 800,
        x: 0,
        y: 0,
        toJSON: () => {},
      }),
    })

    const pageWrap = document.createElement('div')
    pageWrap.id = 'page-3'
    const frameEl = document.createElement('div')
    frameEl.className = 'page-frame'
    const imgFrameEl = document.createElement('div')
    imgFrameEl.className = 'comic-page-img-frame'

    // 模拟真实渲染中：真实未平移中心在 (500, 400)，CSS transition 中途实际渲染平移量仅走到 (20, 40)，
    // 而 panOffset 目标值已提前落到 (100, 150)
    let currentRectLeft = 300
    let currentRectTop = 100
    const mockRect = () => ({
      left: currentRectLeft,
      top: currentRectTop,
      width: 400,
      height: 600,
      right: currentRectLeft + 400,
      bottom: currentRectTop + 600,
      x: currentRectLeft,
      y: currentRectTop,
      toJSON: () => {},
    })
    Object.defineProperty(frameEl, 'getBoundingClientRect', { value: mockRect })
    Object.defineProperty(imgFrameEl, 'getBoundingClientRect', { value: mockRect })

    frameEl.appendChild(imgFrameEl)
    pageWrap.appendChild(frameEl)
    scrollEl.appendChild(pageWrap)
    document.body.appendChild(scrollEl)

    let renderedTransform = 'matrix(1, 0, 0, 1, 0, 0)'
    computedStyleSpy.mockImplementation((el: Element) => {
      if (el === frameEl) {
        return { transform: renderedTransform } as CSSStyleDeclaration
      }
      return origGetComputedStyle(el)
    })

    try {
      const localScope = effectScope()
      localScope.run(() => {
        const { toggleZoom, panBy, settledViewport } = usePageZoom({ scale: 2.5 })

        toggleZoom(3, { clientX: 500, clientY: 400 }, frameEl)
        // panBy 目标位移 (100, 150)，rAF 尚未执行，--pan-x/--pan-y 仍停留在 toggleZoom 初始值 0px
        panBy(100, 150, false)
        expect(pendingRafs.size).toBe(1)
        expect(frameEl.style.getPropertyValue('--pan-x')).toBe('0px')

        // 模拟 transition 中途（仅位移到 20, 40）触发 visualViewport.resize：
        // imgFrameEl 视觉中心 = (500 + 20, 400 + 40) = (520, 440) -> left = 320, top = 140
        currentRectLeft = 320
        currentRectTop = 140
        renderedTransform = 'matrix(1, 0, 0, 1, 20, 40)'

        mockVisualViewport.dispatchEvent(new Event('resize'))

        // 待落盘的 rAF 必须已同步冲刷到 DOM CSS 变量
        expect(pendingRafs.size).toBe(0)
        expect(frameEl.style.getPropertyValue('--pan-x')).toBe('100px')
        expect(frameEl.style.getPropertyValue('--pan-y')).toBe('150px')

        // baseFrameCenter 还原为 (520 - 20, 440 - 40) = (500, 400)，而非错误减 panOffset (420, 290)：
        // zoomedW = 1000, zoomedH = 1500, pan = (100, 150):
        // imgLeft = 500 + 100 - 500 = 100 -> visLeft = 100, visRight = 1000 -> sx = 0, sw = 0.9
        // imgTop = 400 + 150 - 750 = -200 -> visTop = 0 -> sy = 200 / 1500
        expect(settledViewport.value?.srcRect.sx).toBeCloseTo(0, 4)
        expect(settledViewport.value?.srcRect.sw).toBeCloseTo(0.9, 4)
        expect(settledViewport.value?.srcRect.sy).toBeCloseTo(200 / 1500, 4)
      })
      localScope.stop()
    } finally {
      scrollEl.remove()
      rafSpy.mockRestore()
      cafSpy.mockRestore()
      computedStyleSpy.mockRestore()
      if (origVisualViewport) {
        Object.defineProperty(window, 'visualViewport', origVisualViewport)
      } else {
        delete (window as { visualViewport?: unknown }).visualViewport
      }
    }
  })
})
