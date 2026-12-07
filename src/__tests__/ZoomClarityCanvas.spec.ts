import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import ZoomClarityCanvas from '@/components/reader/ZoomClarityCanvas.vue'
import {
  BACKING_SHRINK_HYSTERESIS_MS,
  IOS_SAFE_MAX_CANVAS_PIXELS,
  MAX_CANVAS_DIMENSION,
  clampCanvasBackingSize,
  computeSourceUploadRegion,
  getRuntimeMaxCanvasPixels,
  resetCanvasBlankProbeMemo,
} from '@/utils/canvasBackingGuard'
import { destroySharedRcasRuntime, getSharedRcasRuntime } from '@/utils/rcasRuntime'
import { FSR_RCAS_LIMIT, RCAS_GLSL_FRAG_SHADER, RCAS_WGSL_SHADER } from '@/utils/rcasShaders'
import { runInWebGpuErrorScopes } from '@/utils/webgpuErrorScope'
import { evaluateRcasPixel, type RgbSample } from './rcasReference'
import {
  destroySharedTileUpscaler,
  getSharedTileUpscaler,
  resetWebGpuF16SupportCache,
} from '@/composables/useTileUpscaler'
import { useAuth } from '@/composables/useAuth'
import { useZoomClarity } from '@/composables/useZoomClarity'
import type { ZoomSettledViewport } from '@/composables/usePageZoom'
import { clearSrResultCache, getSrResultCacheStats } from '@/utils/srResultCache'
import { flushAsync } from './testUtils'

type AnyFn = (...args: unknown[]) => unknown

function mockVoid() {
  return vi.fn<(...args: unknown[]) => void>()
}

function mockObj() {
  return vi.fn<(...args: unknown[]) => Record<string, unknown>>(() => ({}))
}

function createMockWebGL2(options?: {
  maxTexSize?: number
  cornerAlpha?: number
  onReadPixels?: (buf: Uint8Array) => void
}) {
  const cornerAlpha = options?.cornerAlpha ?? 255
  return {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    MAX_TEXTURE_SIZE: 0x0d33,
    TEXTURE0: 0x84c0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    CLAMP_TO_EDGE: 0x812f,
    LINEAR: 0x2601,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    TRIANGLES: 0x0004,
    createShader: mockObj(),
    shaderSource: mockVoid(),
    compileShader: mockVoid(),
    getShaderParameter: vi.fn<() => boolean>(() => true),
    deleteShader: mockVoid(),
    createProgram: mockObj(),
    attachShader: mockVoid(),
    linkProgram: mockVoid(),
    getProgramParameter: vi.fn<() => boolean>(() => true),
    deleteProgram: mockVoid(),
    createVertexArray: mockObj(),
    bindVertexArray: mockVoid(),
    deleteVertexArray: mockVoid(),
    createTexture: mockObj(),
    deleteTexture: mockVoid(),
    activeTexture: mockVoid(),
    bindTexture: mockVoid(),
    texParameteri: mockVoid(),
    pixelStorei: mockVoid(),
    texImage2D: mockVoid(),
    getParameter: vi.fn<() => number>(() => options?.maxTexSize ?? 8192),
    getUniformLocation: vi.fn<(_prog: unknown, name: string) => { name: string }>(
      (_prog, name) => ({ name }),
    ),
    viewport: mockVoid(),
    useProgram: mockVoid(),
    uniform1i: mockVoid(),
    uniform1f: mockVoid(),
    uniform2f: mockVoid(),
    uniform4f: mockVoid(),
    drawArrays: mockVoid(),
    readPixels: vi.fn<
      (
        x: number,
        y: number,
        w: number,
        h: number,
        fmt: number,
        type: number,
        pixels: Uint8Array,
      ) => void
    >((_x, _y, _w, _h, _fmt, _type, pixels) => {
      if (options?.onReadPixels) {
        options.onReadPixels(pixels)
        return
      }
      pixels[0] = 200
      pixels[1] = 200
      pixels[2] = 200
      pixels[3] = cornerAlpha
    }),
    isContextLost: vi.fn<() => boolean>(() => false),
  }
}

function createMockWebGpuDevice(options?: {
  lostPromise?: Promise<{ reason: string; message: string }>
  popErrorScope?: () => Promise<{ message: string } | null>
  probeCornerAlpha?: () => number
}) {
  const mockTextureDestroy = mockVoid()
  const mockBufferDestroy = mockVoid()
  const mockDeviceDestroy = mockVoid()
  const mockCopyTextureToBuffer = mockVoid()

  const device = {
    limits: { maxTextureDimension2D: 8192 },
    lost: options?.lostPromise ?? new Promise<never>(() => {}),
    addEventListener: mockVoid(),
    removeEventListener: mockVoid(),
    pushErrorScope: vi.fn<(filter: string) => void>(),
    popErrorScope: vi.fn<() => Promise<{ message: string } | null>>(
      options?.popErrorScope ?? (async () => null),
    ),
    createShaderModule: vi.fn<
      () => { getCompilationInfo: () => Promise<{ messages: Array<{ type: string }> }> }
    >(() => ({
      getCompilationInfo: vi.fn<() => Promise<{ messages: Array<{ type: string }> }>>(async () => ({
        messages: [],
      })),
    })),
    createSampler: mockObj(),
    createBuffer: vi.fn<
      () => {
        destroy: typeof mockBufferDestroy
        mapAsync: () => Promise<void>
        getMappedRange: () => ArrayBuffer
        unmap: () => void
      }
    >(() => ({
      destroy: mockBufferDestroy,
      mapAsync: vi.fn<() => Promise<void>>(async () => {}),
      getMappedRange: vi.fn<() => ArrayBuffer>(() => {
        const alpha = options?.probeCornerAlpha ? options.probeCornerAlpha() : 255
        return new Uint8Array([255, 255, 255, alpha]).buffer
      }),
      unmap: mockVoid(),
    })),
    createRenderPipeline: vi.fn<() => { getBindGroupLayout: () => Record<string, unknown> }>(
      () => ({
        getBindGroupLayout: mockObj(),
      }),
    ),
    createTexture: vi.fn<
      () => { createView: () => Record<string, unknown>; destroy: typeof mockTextureDestroy }
    >(() => ({
      createView: mockObj(),
      destroy: mockTextureDestroy,
    })),
    createBindGroup: mockObj(),
    createCommandEncoder: vi.fn<
      () => {
        beginRenderPass: () => {
          setPipeline: AnyFn
          setBindGroup: AnyFn
          draw: AnyFn
          end: AnyFn
        }
        copyTextureToBuffer: typeof mockCopyTextureToBuffer
        finish: () => Record<string, unknown>
      }
    >(() => ({
      beginRenderPass: vi.fn<
        () => { setPipeline: AnyFn; setBindGroup: AnyFn; draw: AnyFn; end: AnyFn }
      >(() => ({
        setPipeline: mockVoid(),
        setBindGroup: mockVoid(),
        draw: mockVoid(),
        end: mockVoid(),
      })),
      copyTextureToBuffer: mockCopyTextureToBuffer,
      finish: mockObj(),
    })),
    queue: {
      copyExternalImageToTexture: mockVoid(),
      writeBuffer: mockVoid(),
      submit: mockVoid(),
    },
    destroy: mockDeviceDestroy,
  }

  return {
    device,
    mockTextureDestroy,
    mockBufferDestroy,
    mockDeviceDestroy,
    mockCopyTextureToBuffer,
  }
}

function createReadyImage(
  w = 800,
  h = 1200,
  src = '/api/library/jm/1/pages/1/file',
): HTMLImageElement {
  const img = document.createElement('img')
  img.className = 'comic-page-img'
  Object.defineProperty(img, 'complete', { value: true, configurable: true })
  Object.defineProperty(img, 'naturalWidth', { value: w, configurable: true })
  Object.defineProperty(img, 'naturalHeight', { value: h, configurable: true })
  Object.defineProperty(img, 'currentSrc', { value: src, configurable: true })
  img.src = src
  return img
}

function makeViewport(overrides: Partial<ZoomSettledViewport> = {}): ZoomSettledViewport {
  return {
    pageIndex: 1,
    scale: 2.5,
    panX: 0,
    panY: 0,
    srcRect: { sx: 0, sy: 0.2, sw: 1, sh: 0.6 },
    viewportWidth: 800,
    viewportHeight: 600,
    ...overrides,
  }
}

describe('ZoomClarityCanvas & rcasShaders GPU guardrails', () => {
  const originalGpuDescriptor = Object.getOwnPropertyDescriptor(navigator, 'gpu')
  const originalResizeObserver = globalThis.ResizeObserver
  const originalIntersectionObserver = globalThis.IntersectionObserver
  const originalDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio')

  let getContextSpy: MockInstance | null = null
  let lastResizeCallback: ResizeObserverCallback | null = null
  let lastResizeObserveOptions: ResizeObserverOptions | undefined
  let lastIntersectionCallback: IntersectionObserverCallback | null = null

  beforeEach(() => {
    clearSrResultCache()
    destroySharedRcasRuntime()
    destroySharedTileUpscaler()
    resetCanvasBlankProbeMemo()
    lastResizeCallback = null
    lastResizeObserveOptions = undefined
    lastIntersectionCallback = null

    Object.defineProperty(navigator, 'gpu', {
      value: undefined,
      configurable: true,
      writable: true,
    })

    Object.defineProperty(window, 'devicePixelRatio', {
      value: 2,
      configurable: true,
    })

    class MockResizeObserver {
      callback: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.callback = cb
        lastResizeCallback = cb
      }
      observe(_target: Element, options?: ResizeObserverOptions) {
        lastResizeObserveOptions = options
      }
      unobserve() {}
      disconnect() {}
    }

    class MockIntersectionObserver {
      callback: IntersectionObserverCallback
      constructor(cb: IntersectionObserverCallback) {
        this.callback = cb
        lastIntersectionCallback = cb
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return []
      }
      readonly root = null
      readonly rootMargin = '0px'
      readonly thresholds = [0]
    }

    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
    globalThis.IntersectionObserver =
      MockIntersectionObserver as unknown as typeof IntersectionObserver
  })

  afterEach(() => {
    getContextSpy?.mockRestore()
    getContextSpy = null
    clearSrResultCache()
    destroySharedRcasRuntime()
    destroySharedTileUpscaler()
    resetCanvasBlankProbeMemo()
    vi.useRealTimers()

    if (originalGpuDescriptor) {
      Object.defineProperty(navigator, 'gpu', originalGpuDescriptor)
    } else {
      Object.defineProperty(navigator, 'gpu', {
        value: undefined,
        configurable: true,
        writable: true,
      })
    }

    if (originalDpr) {
      Object.defineProperty(window, 'devicePixelRatio', originalDpr)
    }
    globalThis.ResizeObserver = originalResizeObserver
    globalThis.IntersectionObserver = originalIntersectionObserver
  })

  it('strictly clamps backing pixel dimensions under 16.7 MP, 4096 edge, and visible viewport * dpr', () => {
    const viewportClamped = clampCanvasBackingSize({
      cssWidth: 3000,
      cssHeight: 18000,
      dpr: 3,
      viewportWidth: 430,
      viewportHeight: 932,
      maxTextureDimension2D: 8192,
    })
    expect(viewportClamped.clamped).toBe(true)
    expect(viewportClamped.width).toBeLessThanOrEqual(430 * 3)
    expect(viewportClamped.height).toBeLessThanOrEqual(932 * 3)
    expect(viewportClamped.width * viewportClamped.height).toBeLessThan(IOS_SAFE_MAX_CANVAS_PIXELS)

    const areaClamped = clampCanvasBackingSize({
      cssWidth: 2000,
      cssHeight: 2000,
      dpr: 3,
      devicePixelWidth: 6000,
      devicePixelHeight: 6000,
      viewportWidth: 2000,
      viewportHeight: 2000,
      maxTextureDimension2D: 8192,
    })
    expect(areaClamped.width).toBeLessThanOrEqual(MAX_CANVAS_DIMENSION)
    expect(areaClamped.height).toBeLessThanOrEqual(MAX_CANVAS_DIMENSION)
    expect(areaClamped.width * areaClamped.height).toBeLessThan(IOS_SAFE_MAX_CANVAS_PIXELS)

    const hwClamped = clampCanvasBackingSize({
      cssWidth: 1600,
      cssHeight: 1200,
      dpr: 2,
      viewportWidth: 1600,
      viewportHeight: 1200,
      maxTextureDimension2D: 2048,
    })
    expect(hwClamped.width).toBeLessThanOrEqual(2048)
    expect(hwClamped.height).toBeLessThanOrEqual(2048)
  })

  it('never calls getContext(webgpu) when WebGPU adapter fails, falls back to WebGL2, and tears down width=0 on resetZoom/unmount/offscreen', async () => {
    const mockGl = createMockWebGL2()
    const contextCalls: Array<{ canvas: HTMLCanvasElement; type: string }> = []

    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<null>>(async () => null),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })

    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement, type: string) {
        contextCalls.push({ canvas: this, type })
        if (type === 'webgl2') return mockGl as unknown as WebGL2RenderingContext
        return null
      } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const img = createReadyImage(800, 1200)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'soft',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport(),
        sourceImage: img,
      },
    })

    await flushAsync()

    expect(lastResizeObserveOptions).toEqual({ box: 'device-pixel-content-box' })
    expect(contextCalls.some((c) => c.type === 'webgpu')).toBe(false)
    expect(contextCalls.some((c) => c.type === 'webgl2')).toBe(true)

    const canvas = wrapper.find('canvas').element as HTMLCanvasElement
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')
    expect(canvas.dataset.backend).toBe('webgl2')
    expect(canvas.width).toBeGreaterThan(0)
    expect(canvas.height).toBeGreaterThan(0)
    expect(canvas.width * canvas.height).toBeLessThan(IOS_SAFE_MAX_CANVAS_PIXELS)

    // Off-screen eviction via IntersectionObserver immediately releases texture & zeroes canvas
    lastIntersectionCallback?.(
      [{ isIntersecting: false } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    )
    await nextTick()
    expect(wrapper.find('.zoom-clarity-layer').classes()).not.toContain('is-visible')
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
    expect(mockGl.deleteTexture).toHaveBeenCalled()

    // Re-entering viewport re-renders cleanly
    lastIntersectionCallback?.(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    )
    await flushAsync()
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')
    expect(canvas.width).toBeGreaterThan(0)

    // Deactivating zoom (!active) synchronously zeroes canvas
    await wrapper.setProps({ active: false } as Record<string, unknown>)
    expect(wrapper.find('.zoom-clarity-layer').classes()).not.toContain('is-visible')
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)

    // Re-activate then unmount -> cleans up cleanly
    await wrapper.setProps({ active: true } as Record<string, unknown>)
    await flushAsync()
    expect(canvas.width).toBeGreaterThan(0)

    wrapper.unmount()
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
  })

  it('replaces the <canvas> DOM node via canvasKey before requesting webgl2 when WebGPU fails after binding or device.lost fires', async () => {
    const mockGl = createMockWebGL2()
    const boundWebGpuCanvases = new Set<HTMLCanvasElement>()
    const webgl2RequestedOnWebGpuCanvas: HTMLCanvasElement[] = []

    let resolveDeviceLost!: (info: { reason: string; message: string }) => void
    const deviceLostPromise = new Promise<{ reason: string; message: string }>((resolve) => {
      resolveDeviceLost = resolve
    })

    const { device, mockTextureDestroy, mockDeviceDestroy } = createMockWebGpuDevice({
      lostPromise: deviceLostPromise,
    })

    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<{ requestDevice: () => Promise<typeof device> }>>(
          async () => ({
            requestDevice: vi.fn<() => Promise<typeof device>>(async () => device),
          }),
        ),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })

    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement, type: string) {
        if (type === 'webgpu') {
          boundWebGpuCanvases.add(this)
          return {
            configure: mockVoid(),
            getCurrentTexture: vi.fn<() => { createView: () => Record<string, unknown> }>(() => ({
              createView: mockObj(),
            })),
          } as unknown as GPUCanvasContext
        }
        if (type === 'webgl2') {
          if (boundWebGpuCanvases.has(this)) {
            webgl2RequestedOnWebGpuCanvas.push(this)
            return null
          }
          return mockGl as unknown as WebGL2RenderingContext
        }
        return null
      } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const img = createReadyImage(800, 1200)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'sharp',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport(),
        sourceImage: img,
      },
    })

    await flushAsync()

    const initialCanvas = wrapper.find('canvas').element as HTMLCanvasElement
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')
    expect(initialCanvas.dataset.backend).toBe('webgpu')
    expect(boundWebGpuCanvases.has(initialCanvas)).toBe(true)

    // Trigger WebGPU device.lost asynchronously
    resolveDeviceLost({ reason: 'destroyed', message: 'GPU reset' })
    await flushAsync()

    // Old WebGPU-bound canvas must NEVER have getContext('webgl2') called on it
    expect(webgl2RequestedOnWebGpuCanvas).toHaveLength(0)
    expect(initialCanvas.width).toBe(0)
    expect(initialCanvas.height).toBe(0)
    expect(mockTextureDestroy).toHaveBeenCalled()
    expect(mockDeviceDestroy).toHaveBeenCalled()

    // A brand-new <canvas> DOM node was mounted via canvasKey and rendered via WebGL2
    const replacedCanvas = wrapper.find('canvas').element as HTMLCanvasElement
    expect(replacedCanvas).not.toBe(initialCanvas)
    expect(replacedCanvas.dataset.backend).toBe('webgl2')
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')
    expect(wrapper.emitted('fallback')?.[0]?.[0]).toContain('webgpu-device-lost')

    wrapper.unmount()
  })

  it('instantly hides overlay to reveal native <img> on webglcontextlost and restores on webglcontextrestored', async () => {
    const mockGl = createMockWebGL2()
    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement, type: string) {
        if (type === 'webgl2') return mockGl as unknown as WebGL2RenderingContext
        return null
      } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const img = createReadyImage(800, 1200)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'soft',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport(),
        sourceImage: img,
      },
    })

    await flushAsync()
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')

    const canvas = wrapper.find('canvas').element as HTMLCanvasElement
    const lostEvent = new Event('webglcontextlost', { cancelable: true })
    canvas.dispatchEvent(lostEvent)
    await nextTick()

    expect(lostEvent.defaultPrevented).toBe(true)
    expect(wrapper.find('.zoom-clarity-layer').classes()).not.toContain('is-visible')
    expect(wrapper.emitted('fallback')).toContainEqual(['webglcontextlost'])

    canvas.dispatchEvent(new Event('webglcontextrestored'))
    await flushAsync()
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')

    // Suppress spurious fallback('webglcontextlost') when tab transitions to hidden / deliberate runtime teardown
    const fallbackCountBeforeHide = wrapper.emitted('fallback')?.length ?? 0
    const origVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    try {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      })
      document.dispatchEvent(new Event('visibilitychange'))
      canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
      await nextTick()

      expect(wrapper.find('.zoom-clarity-layer').classes()).not.toContain('is-visible')
      expect(wrapper.emitted('fallback')?.length ?? 0).toBe(fallbackCountBeforeHide)

      // Hide & return while unzoomed (!active) must still replace the <canvas> node on visible so later zoom
      // receives a fresh <canvas> that does NOT suppress genuine webglcontextlost fallbacks
      await wrapper.setProps({ active: false } as Record<string, unknown>)
      await nextTick()
      const hiddenCanvas = wrapper.find('canvas').element as HTMLCanvasElement
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      })
      document.dispatchEvent(new Event('visibilitychange'))
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      })
      document.dispatchEvent(new Event('visibilitychange'))
      await nextTick()

      const freshCanvas = wrapper.find('canvas').element as HTMLCanvasElement
      expect(freshCanvas).not.toBe(hiddenCanvas)

      await wrapper.setProps({ active: true } as Record<string, unknown>)
      await flushAsync()
      expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')

      freshCanvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
      await nextTick()
      expect(wrapper.emitted('fallback')?.length ?? 0).toBe(fallbackCountBeforeHide + 1)
    } finally {
      if (origVisibility) {
        Object.defineProperty(document, 'visibilityState', origVisibility)
      } else {
        delete (document as unknown as { visibilityState?: unknown }).visibilityState
      }
    }

    wrapper.unmount()
  })

  it('applies backing-buffer shrink hysteresis (grow immediate, shrink delayed 1s) and recovers from iOS silent-blank corner probe', async () => {
    vi.useFakeTimers()
    let readCall = 0
    const mockGl = createMockWebGL2({
      onReadPixels: (buf) => {
        readCall += 1
        const alpha = readCall === 1 ? 0 : 255
        buf[0] = 255
        buf[1] = 255
        buf[2] = 255
        buf[3] = alpha
      },
    })

    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement, type: string) {
        if (type === 'webgl2') return mockGl as unknown as WebGL2RenderingContext
        return null
      } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const img = createReadyImage(800, 1200)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'soft',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport({ viewportWidth: 1000, viewportHeight: 800 }),
        sourceImage: img,
      },
    })

    await flushAsync()
    const canvas = wrapper.find('canvas').element as HTMLCanvasElement

    expect(readCall).toBe(2)
    expect(getRuntimeMaxCanvasPixels()).toBeLessThan(16_000_000)
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')
    const widthAfterRecovery = canvas.width
    const heightAfterRecovery = canvas.height
    expect(widthAfterRecovery).toBeGreaterThan(0)

    // Shrink via ResizeObserver: backing size stays at larger buffer during 1000ms hysteresis window
    lastResizeCallback?.(
      [
        {
          devicePixelContentBoxSize: [{ inlineSize: 400, blockSize: 300 }],
          contentRect: { width: 200, height: 150 },
        } as unknown as ResizeObserverEntry,
      ],
      {} as ResizeObserver,
    )
    await flushAsync()
    expect(canvas.width).toBe(widthAfterRecovery)
    expect(canvas.height).toBe(heightAfterRecovery)

    // After BACKING_SHRINK_HYSTERESIS_MS (1000ms), backing shrinks to 400x300 and hides stale frame until redraw commits
    vi.advanceTimersByTime(BACKING_SHRINK_HYSTERESIS_MS)
    expect((wrapper.vm as unknown as { frameCommitted: boolean }).frameCommitted).toBe(false)
    expect(canvas.width).toBe(400)
    expect(canvas.height).toBe(300)
    await flushAsync()
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')

    // Grow via ResizeObserver: applies IMMEDIATELY without waiting
    lastResizeCallback?.(
      [
        {
          devicePixelContentBoxSize: [{ inlineSize: 700, blockSize: 500 }],
          contentRect: { width: 350, height: 250 },
        } as unknown as ResizeObserverEntry,
      ],
      {} as ResizeObserver,
    )
    await flushAsync()
    expect(canvas.width).toBe(700)
    expect(canvas.height).toBe(500)

    wrapper.unmount()
  })

  it('does not mount GPU work or show canvas when clarityLevel is off', async () => {
    const mockGl = createMockWebGL2()
    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(() => mockGl as unknown as WebGL2RenderingContext)

    const img = createReadyImage(800, 1200)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'off',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport(),
        sourceImage: img,
      },
    })

    await flushAsync()
    const canvas = wrapper.find('canvas').element as HTMLCanvasElement
    expect(getContextSpy).not.toHaveBeenCalled()
    expect(wrapper.find('.zoom-clarity-layer').classes()).not.toContain('is-visible')
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)

    wrapper.unmount()
  })

  it('catches WebGPU out-of-memory error scope, replaces <canvas> via canvasKey, and falls back to WebGL2', async () => {
    const mockGl = createMockWebGL2()
    const boundWebGpuCanvases = new Set<HTMLCanvasElement>()
    const webgl2OnWebGpuCanvas: HTMLCanvasElement[] = []

    let scopeCall = 0
    const { device } = createMockWebGpuDevice({
      popErrorScope: async () => {
        scopeCall += 1
        return scopeCall === 4 ? { message: 'out of memory' } : null
      },
    })

    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<{ requestDevice: () => Promise<typeof device> }>>(
          async () => ({
            requestDevice: vi.fn<() => Promise<typeof device>>(async () => device),
          }),
        ),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })

    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement, type: string) {
        if (type === 'webgpu') {
          boundWebGpuCanvases.add(this)
          return {
            configure: mockVoid(),
            getCurrentTexture: vi.fn<() => { createView: () => Record<string, unknown> }>(() => ({
              createView: mockObj(),
            })),
          } as unknown as GPUCanvasContext
        }
        if (type === 'webgl2') {
          if (boundWebGpuCanvases.has(this)) {
            webgl2OnWebGpuCanvas.push(this)
            return null
          }
          return mockGl as unknown as WebGL2RenderingContext
        }
        return null
      } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const img = createReadyImage(800, 1200)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'soft',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport(),
        sourceImage: img,
      },
    })

    await flushAsync()

    expect(device.pushErrorScope).toHaveBeenCalledWith('out-of-memory')
    expect(device.pushErrorScope).toHaveBeenCalledWith('validation')
    expect(webgl2OnWebGpuCanvas).toHaveLength(0)

    const activeCanvas = wrapper.find('canvas').element as HTMLCanvasElement
    expect(boundWebGpuCanvases.has(activeCanvas)).toBe(false)
    expect(activeCanvas.dataset.backend).toBe('webgl2')
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')

    wrapper.unmount()
  })

  it('encodes WebGPU corner probe in the same submit, retries WebGPU on silent-blank without swapping to WebGL2, and calls unconfigure on teardown', async () => {
    let probeRead = 0
    const mockUnconfigure = mockVoid()
    const { device, mockCopyTextureToBuffer } = createMockWebGpuDevice({
      probeCornerAlpha: () => {
        probeRead += 1
        return probeRead === 1 ? 0 : 255
      },
    })

    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<{ requestDevice: () => Promise<typeof device> }>>(
          async () => ({
            requestDevice: vi.fn<() => Promise<typeof device>>(async () => device),
          }),
        ),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })

    const requestedTypes: string[] = []
    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement, type: string) {
        requestedTypes.push(type)
        if (type === 'webgpu') {
          return {
            configure: mockVoid(),
            unconfigure: mockUnconfigure,
            getCurrentTexture: vi.fn<() => { createView: () => Record<string, unknown> }>(() => ({
              createView: mockObj(),
            })),
          } as unknown as GPUCanvasContext
        }
        return null
      } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const img = createReadyImage(800, 1200)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'soft',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport({ viewportWidth: 1000, viewportHeight: 800 }),
        sourceImage: img,
      },
    })

    await flushAsync()

    // Single encoder/submit per render pass (2 passes total: initial blank + retried WebGPU at halved cap)
    expect(probeRead).toBe(2)
    expect(device.createCommandEncoder).toHaveBeenCalledTimes(2)
    expect(device.queue.submit).toHaveBeenCalledTimes(2)
    expect(mockCopyTextureToBuffer).toHaveBeenCalledTimes(2)
    // Stayed on WebGPU without falling through to WebGL2 or replacing the canvas
    expect(requestedTypes).toEqual(['webgpu'])
    expect(wrapper.find('canvas').attributes('data-backend')).toBe('webgpu')
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')

    wrapper.unmount()
    expect(mockUnconfigure).toHaveBeenCalledTimes(1)
  })

  it('downscales oversized visible crops cleanly in computeSourceUploadRegion without stretching UV alignment', () => {
    // 800x12000 tall webtoon with 40% visible height (4800px) on 4096 maxTextureDimension2D GPU
    const tall = computeSourceUploadRegion(800, 12000, { sx: 0, sy: 0.2, sw: 1, sh: 0.4 }, 4096)
    expect(tall.isFullImage).toBe(false)
    expect(tall.needsDownscale).toBe(true)
    expect(tall.srcCropW).toBe(800)
    expect(tall.srcCropH).toBeGreaterThanOrEqual(4804)
    expect(tall.uploadW).toBeLessThanOrEqual(4096)
    expect(tall.uploadH).toBeLessThanOrEqual(4096)
    // Local UV maps back to exact source [2400, 7200] inside [cropY, cropY + srcCropH]
    expect(tall.cropY + tall.localUvRect.sy * tall.srcCropH).toBeCloseTo(2400, 3)
    expect(tall.localUvRect.sh * tall.srcCropH).toBeCloseTo(4800, 3)
    expect(tall.localUvRect.sw * tall.srcCropW).toBeCloseTo(800, 3)

    // 6000x9000 giant scan with >16 MP visible crop stays within area cap and exact UV mapping
    const scan = computeSourceUploadRegion(6000, 9000, { sx: 0.1, sy: 0.1, sw: 0.8, sh: 0.8 }, 8192)
    expect(scan.needsDownscale).toBe(true)
    expect(scan.uploadW * scan.uploadH).toBeLessThanOrEqual(16_000_000)
    expect(scan.cropX + scan.localUvRect.sx * scan.srcCropW).toBeCloseTo(600, 3)
    expect(scan.localUvRect.sw * scan.srcCropW).toBeCloseTo(4800, 3)
  })

  it('hides stale frame synchronously on pan settle and preserves devicePixelContentBoxSize when sw/sh are unchanged', async () => {
    vi.useFakeTimers()
    const mockGl = createMockWebGL2()
    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement, type: string) {
        if (type === 'webgl2') return mockGl as unknown as WebGL2RenderingContext
        return null
      } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const img = createReadyImage(800, 1200)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'soft',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport({
          viewportWidth: 600,
          viewportHeight: 500,
          srcRect: { sx: 0, sy: 0.1, sw: 1, sh: 0.5 },
        }),
        sourceImage: img,
      },
    })

    // Mock CSS layout box smaller than ResizeObserver device-pixel box so preserving observedDevicePx is observable
    const hostDiv = wrapper.find('.zoom-clarity-layer').element as HTMLDivElement
    Object.defineProperty(hostDiv, 'getBoundingClientRect', {
      value: () => ({
        left: 0,
        top: 0,
        width: 400,
        height: 300,
        right: 400,
        bottom: 300,
        x: 0,
        y: 0,
        toJSON: () => {},
      }),
    })

    await flushAsync()

    // ResizeObserver delivers exact device-pixel dimensions (950x710 > 800x600 fallback)
    lastResizeCallback?.(
      [
        {
          devicePixelContentBoxSize: [{ inlineSize: 950, blockSize: 710 }],
          contentRect: { width: 400, height: 300 },
        } as unknown as ResizeObserverEntry,
      ],
      {} as ResizeObserver,
    )
    await flushAsync()

    const canvas = wrapper.find('canvas').element as HTMLCanvasElement
    expect(canvas.width).toBe(950)
    expect(canvas.height).toBe(710)
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')

    // Pure translation pan: sy shifts 0.1 -> 0.3 while sw/sh stay 1 x 0.5
    let visibleDuringPanDraw: boolean | null = null
    mockGl.drawArrays.mockImplementationOnce(() => {
      visibleDuringPanDraw = wrapper.find('.zoom-clarity-layer').classes().includes('is-visible')
    })

    await wrapper.setProps({
      settledViewport: makeViewport({
        viewportWidth: 600,
        viewportHeight: 500,
        panY: -100,
        srcRect: { sx: 0, sy: 0.3, sw: 1, sh: 0.5 },
      }),
    } as Record<string, unknown>)

    await flushAsync()

    // While the new pan crop was rendering at the moved overlayBoxStyle, stale frame was hidden (no flash)
    expect(visibleDuringPanDraw).toBe(false)

    // Even after shrink hysteresis window elapses, canvas stays at 950x710 (observedDevicePx was preserved)
    vi.advanceTimersByTime(BACKING_SHRINK_HYSTERESIS_MS)
    await flushAsync()
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')
    expect(canvas.width).toBe(950)
    expect(canvas.height).toBe(710)

    wrapper.unmount()
  })

  it('produces clear monotonic contrast boost off < soft < sharp on black-on-white manga edges while keeping zero ringing halos and halftone safety', () => {
    const gray = (v: number): RgbSample => [v, v, v]

    // 1. Soft blurred edge touching PURE WHITE (1.0) and dark ink (0.25):
    //    Legacy FSR1 hitMin/hitMax collapsed to 0 here; our shader must sharpen visibly (off < soft < sharp) within [0.25, 1.0]
    const brightEdge = {
      e: gray(0.75),
      b: gray(0.75),
      h: gray(0.75),
      d: gray(1.0),
      f: gray(0.25),
      cubic: gray(0.79),
    }
    const offBright = evaluateRcasPixel({ ...brightEdge, level: 'off' })[0]
    const softBright = evaluateRcasPixel({ ...brightEdge, level: 'soft' })[0]
    const sharpBright = evaluateRcasPixel({ ...brightEdge, level: 'sharp' })[0]
    expect(offBright).toBeCloseTo(0.75, 5)
    expect(softBright - offBright).toBeGreaterThan(0.08)
    expect(sharpBright - softBright).toBeGreaterThan(0.06)
    expect(sharpBright).toBeLessThanOrEqual(1.0)

    // 2. Soft blurred edge touching PURE BLACK (0.0) and light gray (0.75): sharp < soft < off, >= 0.0
    const darkEdge = {
      e: gray(0.25),
      b: gray(0.25),
      h: gray(0.25),
      d: gray(0.75),
      f: gray(0.0),
      cubic: gray(0.21),
    }
    const offDark = evaluateRcasPixel({ ...darkEdge, level: 'off' })[0]
    const softDark = evaluateRcasPixel({ ...darkEdge, level: 'soft' })[0]
    const sharpDark = evaluateRcasPixel({ ...darkEdge, level: 'sharp' })[0]
    expect(offDark).toBeCloseTo(0.25, 5)
    expect(offDark - softDark).toBeGreaterThan(0.08)
    expect(softDark - sharpDark).toBeGreaterThan(0.06)
    expect(sharpDark).toBeGreaterThanOrEqual(0.0)

    // 3. Anti-ringing halo proof on sharp step edge against mid-gray paper (0.85 paper next to 0.05 ink):
    //    ZERO white halo overshoot (> 0.85) even at 'sharp'!
    const paperNextToInk = {
      e: gray(0.85),
      b: gray(0.85),
      h: gray(0.85),
      d: gray(0.85),
      f: gray(0.05),
      cubic: gray(0.92), // simulate raw Catmull-Rom overshoot before clamp
    }
    expect(evaluateRcasPixel({ ...paperNextToInk, level: 'soft' })[0]).toBeLessThanOrEqual(0.85)
    expect(evaluateRcasPixel({ ...paperNextToInk, level: 'sharp' })[0]).toBeLessThanOrEqual(0.85)

    // 4. Anti-ringing halo proof on dark background (0.10) next to white highlight (0.90):
    //    ZERO black halo undershoot (< 0.10) even at 'sharp'!
    const darkBgNextToHighlight = {
      e: gray(0.1),
      b: gray(0.1),
      h: gray(0.1),
      d: gray(0.1),
      f: gray(0.9),
      cubic: gray(0.02),
    }
    expect(
      evaluateRcasPixel({ ...darkBgNextToHighlight, level: 'soft' })[0],
    ).toBeGreaterThanOrEqual(0.1)
    expect(
      evaluateRcasPixel({ ...darkBgNextToHighlight, level: 'sharp' })[0],
    ).toBeGreaterThanOrEqual(0.1)

    // 5. Washed-out continuous 1px thin dark CJK stroke (d=f=e=0.35, b=h=0.95):
    //    Monotonically deepens ink (sharp < soft < off) within FSR_RCAS_LIMIT!
    const thinStroke = {
      e: gray(0.35),
      d: gray(0.35),
      f: gray(0.35),
      b: gray(0.95),
      h: gray(0.95),
    }
    const softStroke = evaluateRcasPixel({ ...thinStroke, level: 'soft' })[0]
    const sharpStroke = evaluateRcasPixel({ ...thinStroke, level: 'sharp' })[0]
    expect(softStroke).toBeLessThan(0.35)
    expect(sharpStroke).toBeLessThan(softStroke)
    expect(sharpStroke).toBeGreaterThanOrEqual(0.35 - FSR_RCAS_LIMIT - 1e-6)

    // 6. Isolated 1px halftone screentone dot (e=0.35 surrounded on all 4 sides by 0.95):
    //    No darkRecovery clumping (< 0.35) — stays >= 0.35!
    const halftoneDot = {
      e: gray(0.35),
      b: gray(0.95),
      d: gray(0.95),
      f: gray(0.95),
      h: gray(0.95),
    }
    expect(evaluateRcasPixel({ ...halftoneDot, level: 'soft' })[0]).toBeGreaterThanOrEqual(0.35)
    expect(evaluateRcasPixel({ ...halftoneDot, level: 'sharp' })[0]).toBeGreaterThanOrEqual(0.35)

    // 7. Flat-area 8x8 DCT noise (contrast < 0.025) is gated off completely
    const flatDctNoise = {
      e: gray(0.91),
      b: gray(0.9),
      d: gray(0.9),
      f: gray(0.9),
      h: gray(0.9),
    }
    expect(evaluateRcasPixel({ ...flatDctNoise, level: 'sharp' })[0]).toBeCloseTo(0.91, 5)
  })

  it('passes exact 1-source-texel uTexelStep, guards against unscaled DPR devicePixelContentBoxSize, and serializes concurrent ResizeObserver during WebGPU fallback', async () => {
    const mockGl = createMockWebGL2()
    let releaseAdapter!: () => void
    const adapterGate = new Promise<void>((resolve) => {
      releaseAdapter = resolve
    })

    let webgpuRenderAttempt = 0
    const { device } = createMockWebGpuDevice({
      popErrorScope: async () => {
        webgpuRenderAttempt += 1
        // Setup scopes (calls 1..2) succeed; first render pass scope (call 3) fails
        return webgpuRenderAttempt === 3 ? { message: 'Instance dropped' } : null
      },
    })

    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<{ requestDevice: () => Promise<typeof device> }>>(
          async () => {
            await adapterGate
            return {
              requestDevice: vi.fn<() => Promise<typeof device>>(async () => device),
            }
          },
        ),
        getPreferredCanvasFormat: () => 'rgba8unorm',
      },
      configurable: true,
    })

    const boundWebGpuCanvases = new Set<HTMLCanvasElement>()
    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement, type: string) {
        if (type === 'webgpu') {
          boundWebGpuCanvases.add(this)
          return {
            configure: mockVoid(),
            unconfigure: mockVoid(),
            getCurrentTexture: vi.fn<() => { createView: () => Record<string, unknown> }>(() => ({
              createView: mockObj(),
            })),
          } as unknown as GPUCanvasContext
        }
        if (type === 'webgl2') {
          return boundWebGpuCanvases.has(this)
            ? null
            : (mockGl as unknown as WebGL2RenderingContext)
        }
        return null
      } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const img = createReadyImage(800, 1200)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'soft',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport({ viewportWidth: 1000, viewportHeight: 800 }),
        sourceImage: img,
      },
    })

    await nextTick()

    // While WebGPU requestAdapter is still in flight, ResizeObserver fires with an unscaled CSS-px dpcb (dpr=2)
    lastResizeCallback?.(
      [
        {
          devicePixelContentBoxSize: [{ inlineSize: 600, blockSize: 400 }],
          contentRect: { width: 600, height: 400 },
        } as unknown as ResizeObserverEntry,
      ],
      {} as ResizeObserver,
    )

    // Unblock WebGPU adapter; single-flight must prevent overlapping WebGPU renders and recover cleanly to WebGL2
    releaseAdapter()
    await flushAsync()

    const canvas = wrapper.find('canvas').element as HTMLCanvasElement
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')
    expect(canvas.dataset.backend).toBe('webgl2')
    // Unscaled 600x400 dpcb under dpr=2 must be ignored in favor of 1200x800 physical backing size
    expect(canvas.width).toBe(1200)
    expect(canvas.height).toBe(800)
    // Exact 1-source-texel step (1/800, 1/1200) passed to uTexelStep uniform
    expect(mockGl.uniform2f).toHaveBeenCalledWith({ name: 'uTexelStep' }, 1 / 800, 1 / 1200)
    // WebGPU pipeline render pass was only entered once (no concurrent error-scope collision)
    expect(device.createCommandEncoder).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  it('releases captured <canvas> GPU resources and zeroes backing size when unmounted while an async render is in flight', async () => {
    const mockGl = createMockWebGL2()
    let releaseAdapter!: () => void
    const adapterGate = new Promise<void>((resolve) => {
      releaseAdapter = resolve
    })

    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<null>>(async () => {
          await adapterGate
          return null
        }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })

    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement, type: string) {
        if (type === 'webgl2') return mockGl as unknown as WebGL2RenderingContext
        return null
      } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const img = createReadyImage(800, 1200)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'soft',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport({ viewportWidth: 800, viewportHeight: 600 }),
        sourceImage: img,
      },
    })

    await nextTick()
    const capturedCanvas = wrapper.find('canvas').element as HTMLCanvasElement

    // Unmount directly (e.g. v-if toggle while props.active is still true) before requestAdapter resolves
    wrapper.unmount()

    // Now the in-flight render resumes and falls through to WebGL2 on the captured detached canvas
    releaseAdapter()
    await flushAsync()

    // Post-await guard must reactively detect isDisposed via shouldRender and release the captured canvas
    expect(mockGl.deleteTexture).toHaveBeenCalled()
    expect(mockGl.deleteProgram).toHaveBeenCalled()
    expect(capturedCanvas.width).toBe(0)
    expect(capturedCanvas.height).toBe(0)
  })

  it('does not drop the final size when ResizeObserver oscillates A -> B -> A while render B is in flight', async () => {
    const mockGl = createMockWebGL2()
    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement, type: string) {
        if (type === 'webgl2') return mockGl as unknown as WebGL2RenderingContext
        return null
      } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const runtime = getSharedRcasRuntime()
    const origRender = runtime.render.bind(runtime)
    const renderedTargets: Array<{ w: number; h: number }> = []
    let pauseOnB = false
    let releaseRenderB: (() => void) | null = null

    vi.spyOn(runtime, 'render').mockImplementation(async (req) => {
      renderedTargets.push({ w: req.targetWidth, h: req.targetHeight })
      if (pauseOnB && req.targetWidth === 900 && req.targetHeight === 600) {
        pauseOnB = false
        await new Promise<void>((resolve) => {
          releaseRenderB = resolve
        })
      }
      return origRender(req)
    })

    const img = createReadyImage(800, 1200)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'soft',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport({ viewportWidth: 1000, viewportHeight: 800 }),
        sourceImage: img,
      },
    })

    // Settle initial render at size A (600x400)
    await flushAsync()
    lastResizeCallback?.(
      [
        {
          devicePixelContentBoxSize: [{ inlineSize: 600, blockSize: 400 }],
          contentRect: { width: 300, height: 200 },
        } as unknown as ResizeObserverEntry,
      ],
      {} as ResizeObserver,
    )
    await flushAsync()
    expect(renderedTargets.at(-1)).toEqual({ w: 600, h: 400 })
    renderedTargets.length = 0

    // Trigger resize to size B (900x600) — pause while render B is in flight
    pauseOnB = true
    lastResizeCallback?.(
      [
        {
          devicePixelContentBoxSize: [{ inlineSize: 900, blockSize: 600 }],
          contentRect: { width: 450, height: 300 },
        } as unknown as ResizeObserverEntry,
      ],
      {} as ResizeObserver,
    )
    await nextTick()
    expect(releaseRenderB).not.toBeNull()

    // While B is in flight, ResizeObserver oscillates back to size A (600x400)
    lastResizeCallback?.(
      [
        {
          devicePixelContentBoxSize: [{ inlineSize: 600, blockSize: 400 }],
          contentRect: { width: 300, height: 200 },
        } as unknown as ResizeObserverEntry,
      ],
      {} as ResizeObserver,
    )

    // Unblock B: single-flight loop must run one final render for A instead of staying stuck at B
    releaseRenderB!()
    await flushAsync()

    expect(renderedTargets).toEqual([
      { w: 900, h: 600 },
      { w: 600, h: 400 },
    ])

    wrapper.unmount()
  })
})

describe('Track C 3A unified canvas 2-stage rendering (RCAS -> Tile SR & 0ms pan UV re-projection)', () => {
  const origGpu = (navigator as Navigator & { gpu?: unknown }).gpu
  const origWorker = globalThis.Worker
  const origOffscreen = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas
  const origCreateImageBitmap = globalThis.createImageBitmap

  beforeEach(() => {
    clearSrResultCache()
    destroySharedRcasRuntime()
    destroySharedTileUpscaler()
    resetCanvasBlankProbeMemo()
    resetWebGpuF16SupportCache()
    const clarity = useZoomClarity()
    clarity.setAiUpscaleSupported(false)
    clarity.setAiUpscaleStatus('idle')
  })

  afterEach(() => {
    clearSrResultCache()
    destroySharedRcasRuntime()
    destroySharedTileUpscaler()
    resetCanvasBlankProbeMemo()
    resetWebGpuF16SupportCache()
    const clarity = useZoomClarity()
    clarity.setAiUpscaleSupported(false)
    clarity.setAiUpscaleStatus('idle')
    Object.defineProperty(navigator, 'gpu', { value: origGpu, configurable: true })
    ;(globalThis as { Worker?: unknown }).Worker = origWorker
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = origOffscreen
    globalThis.createImageBitmap = origCreateImageBitmap
    vi.restoreAllMocks()
  })

  it('includes WGSL fsPassthrough and GLSL uniform early-out, caches 2x texture for 0ms UV re-projection, and evicts on clearCachedBitmap or Stage 1 return', async () => {
    expect(RCAS_WGSL_SHADER).toContain('fn fsPassthrough(')
    expect(RCAS_GLSL_FRAG_SHADER).toContain('if (uSharpness <= 0.0)')

    const gpuMock = createMockWebGpuDevice()
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          features: new Set(['shader-f16']),
          requestDevice: vi.fn<() => Promise<typeof gpuMock.device>>(async () => gpuMock.device),
        })),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })

    const canvas = document.createElement('canvas')
    const requestedContexts: string[] = []
    const mockWebGpuCtx = {
      configure: mockVoid(),
      unconfigure: mockVoid(),
      getCurrentTexture: vi.fn<() => { createView: ReturnType<typeof mockObj> }>(() => ({
        createView: mockObj(),
      })),
    }
    vi.spyOn(canvas, 'getContext').mockImplementation((id: string) => {
      requestedContexts.push(id)
      return id === 'webgpu' ? (mockWebGpuCtx as unknown as GPUCanvasContext) : null
    })

    const runtime = getSharedRcasRuntime()
    const img = createReadyImage(800, 1200)
    const stage1 = await runtime.render({
      canvas,
      image: img,
      level: 'soft',
      uvRect: { sx: 0, sy: 0, sw: 0.5, sh: 0.5 },
      targetWidth: 800,
      targetHeight: 1200,
    })
    expect(stage1).toEqual({ ok: true, backend: 'webgpu' })

    const fakeBitmap = {
      width: 1600,
      height: 2400,
      close: mockVoid(),
    } as unknown as ImageBitmap

    const stage2 = await runtime.renderBitmap({
      canvas,
      bitmap: fakeBitmap,
      cacheKey: 'page-1:full',
      uvRect: { sx: 0.0, sy: 0.0, sw: 0.5, sh: 0.5 },
      targetWidth: 800,
      targetHeight: 1200,
    })
    expect(stage2).toEqual({ ok: true, backend: 'webgpu' })
    expect(runtime.hasCachedBitmap('page-1:full')).toBe(true)
    expect(runtime.hasCachedBitmap('other-key')).toBe(false)
    // Context exclusivity: NEVER requests '2d' on the unified canvas
    expect(requestedContexts).not.toContain('2d')
    expect(requestedContexts).toEqual(['webgpu'])

    // 0ms pan UV re-projection (bitmap: null) skips createTexture & copyExternalImageToTexture completely!
    const texCountBeforePan = gpuMock.device.createTexture.mock.calls.length
    const copyCountBeforePan = gpuMock.device.queue.copyExternalImageToTexture.mock.calls.length
    const panRedraw = await runtime.renderBitmap({
      canvas,
      bitmap: null,
      cacheKey: 'page-1:full',
      uvRect: { sx: 0.25, sy: 0.35, sw: 0.5, sh: 0.5 },
      targetWidth: 800,
      targetHeight: 1200,
    })
    expect(panRedraw).toEqual({ ok: true, backend: 'webgpu' })
    expect(gpuMock.device.createTexture.mock.calls.length).toBe(texCountBeforePan)
    expect(gpuMock.device.queue.copyExternalImageToTexture.mock.calls.length).toBe(
      copyCountBeforePan,
    )

    // Cache miss when cacheKey does not match
    const missRes = await runtime.renderBitmap({
      canvas,
      bitmap: null,
      cacheKey: 'missing-key',
      uvRect: { sx: 0, sy: 0, sw: 0.5, sh: 0.5 },
      targetWidth: 800,
      targetHeight: 1200,
    })
    expect(missRes).toEqual({ ok: false, backend: 'none', reason: 'bitmap-cache-miss' })

    // Returning to Stage 1 RCAS immediately destroys the unreferenced Stage 2 SR GPUTexture & evicts cacheKey
    const destroysBeforeStage1Return = gpuMock.mockTextureDestroy.mock.calls.length
    const stage1Again = await runtime.render({
      canvas,
      image: img,
      level: 'sharp',
      uvRect: { sx: 0, sy: 0, sw: 0.5, sh: 0.5 },
      targetWidth: 800,
      targetHeight: 1200,
    })
    expect(stage1Again).toEqual({ ok: true, backend: 'webgpu' })
    expect(gpuMock.mockTextureDestroy.mock.calls.length).toBeGreaterThan(destroysBeforeStage1Return)
    expect(runtime.hasCachedBitmap('page-1:full')).toBe(false)

    // Re-upload and verify explicit clearCachedBitmap() destroys texture & triggers bitmap-cache-miss
    await runtime.renderBitmap({
      canvas,
      bitmap: fakeBitmap,
      cacheKey: 'page-1:full',
      uvRect: { sx: 0, sy: 0, sw: 0.5, sh: 0.5 },
      targetWidth: 800,
      targetHeight: 1200,
    })
    expect(runtime.hasCachedBitmap('page-1:full')).toBe(true)
    const destroysBeforeClear = gpuMock.mockTextureDestroy.mock.calls.length
    runtime.clearCachedBitmap()
    expect(gpuMock.mockTextureDestroy.mock.calls.length).toBeGreaterThan(destroysBeforeClear)
    expect(runtime.hasCachedBitmap('page-1:full')).toBe(false)
    expect(
      await runtime.renderBitmap({
        canvas,
        bitmap: null,
        cacheKey: 'page-1:full',
        uvRect: { sx: 0, sy: 0, sw: 0.5, sh: 0.5 },
        targetWidth: 800,
        targetHeight: 1200,
      }),
    ).toEqual({ ok: false, backend: 'none', reason: 'bitmap-cache-miss' })
  })

  it('supports WebGL2 0ms cached bitmap UV re-projection without extra texImage2D and evicts cleanly', async () => {
    Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true })
    const mockGl = createMockWebGL2()
    const canvas = document.createElement('canvas')
    vi.spyOn(canvas, 'getContext').mockImplementation((id: string) =>
      id === 'webgl2' ? (mockGl as unknown as WebGL2RenderingContext) : null,
    )

    const runtime = getSharedRcasRuntime()
    const fakeBitmap = {
      width: 1416,
      height: 2000,
      close: mockVoid(),
    } as unknown as ImageBitmap

    const first = await runtime.renderBitmap({
      canvas,
      bitmap: fakeBitmap,
      cacheKey: 'gl-page-1',
      uvRect: { sx: 0, sy: 0, sw: 0.5, sh: 0.5 },
      targetWidth: 700,
      targetHeight: 900,
    })
    expect(first).toEqual({ ok: true, backend: 'webgl2' })
    expect(runtime.hasCachedBitmap('gl-page-1')).toBe(true)
    expect(mockGl.texImage2D).toHaveBeenCalledTimes(1)

    // Pan redraw with bitmap: null skips texImage2D completely and updates uUvRect
    const second = await runtime.renderBitmap({
      canvas,
      bitmap: null,
      cacheKey: 'gl-page-1',
      uvRect: { sx: 0.3, sy: 0.4, sw: 0.5, sh: 0.5 },
      targetWidth: 700,
      targetHeight: 900,
    })
    expect(second).toEqual({ ok: true, backend: 'webgl2' })
    expect(mockGl.texImage2D).toHaveBeenCalledTimes(1)
    expect(mockGl.uniform4f).toHaveBeenLastCalledWith({ name: 'uUvRect' }, 0.3, 0.4, 0.5, 0.5)

    // clearCachedBitmap deletes WebGL bitmap texture and causes cache miss
    runtime.clearCachedBitmap()
    expect(mockGl.deleteTexture).toHaveBeenCalledTimes(1)
    expect(runtime.hasCachedBitmap('gl-page-1')).toBe(false)
    expect(
      await runtime.renderBitmap({
        canvas,
        bitmap: null,
        cacheKey: 'gl-page-1',
        uvRect: { sx: 0.1, sy: 0.1, sw: 0.5, sh: 0.5 },
        targetWidth: 700,
        targetHeight: 900,
      }),
    ).toEqual({ ok: false, backend: 'none', reason: 'bitmap-cache-miss' })
  })

  it('pairs pushErrorScope and popErrorScope exactly 2:2 even when popErrorScope rejects', async () => {
    let popCount = 0
    const gpuMock = createMockWebGpuDevice({
      popErrorScope: async () => {
        popCount += 1
        if (popCount === 3) {
          throw new Error('pop-validation-rejected')
        }
        return null
      },
    })
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          features: new Set(['shader-f16']),
          requestDevice: vi.fn<() => Promise<typeof gpuMock.device>>(async () => gpuMock.device),
        })),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })

    const canvas = document.createElement('canvas')
    vi.spyOn(canvas, 'getContext').mockImplementation((id: string) =>
      id === 'webgpu'
        ? ({
            configure: mockVoid(),
            unconfigure: mockVoid(),
            getCurrentTexture: vi.fn<() => { createView: ReturnType<typeof mockObj> }>(() => ({
              createView: mockObj(),
            })),
          } as unknown as GPUCanvasContext)
        : null,
    )

    const runtime = getSharedRcasRuntime()
    await runtime.render({
      canvas,
      image: createReadyImage(800, 1200),
      level: 'soft',
      uvRect: { sx: 0, sy: 0, sw: 0.5, sh: 0.5 },
      targetWidth: 400,
      targetHeight: 600,
    })

    // 2 pushes for pipeline setup + 2 pushes for render = 4 pushes and strictly 4 pops (never 5-6)
    expect(gpuMock.device.pushErrorScope).toHaveBeenCalledTimes(4)
    expect(gpuMock.device.popErrorScope).toHaveBeenCalledTimes(4)
  })

  it('runs unified clarityLevel=ai Stage 1 soft RCAS -> Stage 2 full-page SR -> 0ms pan UV re-projection with 0 extra Worker calls, and evicts on switch/exit', async () => {
    const gpuMock = createMockWebGpuDevice()
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          features: new Set(['shader-f16']),
          requestDevice: vi.fn<() => Promise<typeof gpuMock.device>>(async () => gpuMock.device),
        })),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })
    ;(globalThis as { Worker?: unknown }).Worker = class {}
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {}
    globalThis.createImageBitmap = vi.fn<
      () => Promise<ImageBitmap>
    >() as unknown as typeof createImageBitmap

    useZoomClarity().setAiUpscaleSupported(true)

    const requestedContexts: string[] = []
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      id: string,
    ) {
      requestedContexts.push(id)
      if (id === 'webgpu') {
        return {
          configure: mockVoid(),
          unconfigure: mockVoid(),
          getCurrentTexture: vi.fn<() => { createView: ReturnType<typeof mockObj> }>(() => ({
            createView: mockObj(),
          })),
        } as unknown as GPUCanvasContext
      }
      return null
    } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const srBitmapClose = mockVoid()
    const srBitmap = {
      width: 1416,
      height: 2000,
      close: srBitmapClose,
    } as unknown as ImageBitmap

    const runtime = getSharedRcasRuntime()
    const renderSpy = vi.spyOn(runtime, 'render')
    const renderBitmapSpy = vi.spyOn(runtime, 'renderBitmap')
    const clearCachedBitmapSpy = vi.spyOn(runtime, 'clearCachedBitmap')

    const upscaler = getSharedTileUpscaler()
    let resolveSr!: (val: Awaited<ReturnType<typeof upscaler.upscale>>) => void
    const upscaleSpy = vi.spyOn(upscaler, 'upscale').mockImplementation(
      (req) =>
        new Promise((resolve) => {
          req.onStatus?.('processing')
          resolveSr = resolve
        }),
    )
    const releaseSpy = vi.spyOn(upscaler, 'releaseSession')
    const markIdleSpy = vi.spyOn(upscaler, 'markIdle')

    const img = createReadyImage(708, 1000)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'ai',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport({
          viewportWidth: 800,
          viewportHeight: 1000,
          srcRect: { sx: 0, sy: 0.1, sw: 0.5, sh: 0.4 },
        }),
        sourceImage: img,
      },
    })

    await flushAsync()
    // Stage 1 'soft' RCAS committed immediately while Stage 2 full-page SR is processing
    expect(renderSpy).toHaveBeenCalledTimes(1)
    expect(renderSpy.mock.calls[0]?.[0].level).toBe('soft')
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('rcas')
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('processing')
    expect(upscaleSpy).toHaveBeenCalledTimes(1)

    // Complete Stage 2 full-page SR -> upgrades seamlessly to 'sr', caches 2x GPU texture, and closes bitmap
    resolveSr({
      ok: true,
      bitmap: srBitmap,
      localUvRect: { sx: 0, sy: 0.1, sw: 0.5, sh: 0.4 },
      coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
      mode: 'full-page',
      tileCount: 15,
    })
    await flushAsync()

    expect(wrapper.find('canvas').attributes('data-stage')).toBe('sr')
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('ready')
    expect(srBitmapClose).toHaveBeenCalledTimes(1)
    expect(requestedContexts).not.toContain('2d')
    expect(renderBitmapSpy).toHaveBeenCalledTimes(1)
    const firstCacheKey = renderBitmapSpy.mock.calls[0]?.[0].cacheKey
    expect(typeof firstCacheKey).toBe('string')
    expect(runtime.hasCachedBitmap(firstCacheKey!)).toBe(true)

    // Pan #1 & Pan #2 across the page -> 0ms cached UV re-projection:
    // ZERO extra Worker upscale calls, ZERO RCAS re-runs, NEVER drops frameCommitted or activeStage!
    await wrapper.setProps({
      settledViewport: makeViewport({
        viewportWidth: 800,
        viewportHeight: 1000,
        panX: -80,
        panY: -120,
        srcRect: { sx: 0.3, sy: 0.4, sw: 0.5, sh: 0.4 },
      }),
    } as Record<string, unknown>)
    // Immediately after sync watcher (before async flush): frame stays committed at 'sr' (no flicker!)
    expect((wrapper.vm as unknown as { frameCommitted: boolean }).frameCommitted).toBe(true)
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('sr')
    await flushAsync()

    expect(upscaleSpy).toHaveBeenCalledTimes(1)
    expect(renderSpy).toHaveBeenCalledTimes(1)
    expect(renderBitmapSpy).toHaveBeenCalledTimes(2)
    expect(renderBitmapSpy.mock.calls[1]?.[0]).toMatchObject({
      bitmap: null,
      cacheKey: firstCacheKey,
      uvRect: { sx: 0.3, sy: 0.4, sw: 0.5, sh: 0.4 },
    })
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('sr')
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('ready')

    // Switching clarityLevel from 'ai' -> 'soft' evicts cached 2x texture, releases Worker session, and renders 'soft' RCAS
    await wrapper.setProps({ clarityLevel: 'soft' } as Record<string, unknown>)
    await flushAsync()
    expect(clearCachedBitmapSpy).toHaveBeenCalled()
    expect(runtime.hasCachedBitmap(firstCacheKey!)).toBe(false)
    expect(releaseSpy).toHaveBeenCalledTimes(1)
    expect(markIdleSpy).not.toHaveBeenCalled()
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('idle')
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('rcas')

    // Reset zoom (active=false) tears down canvas 2x textures immediately and enters warm idle grace via markIdle()
    await wrapper.setProps({ active: false } as Record<string, unknown>)
    expect(markIdleSpy).toHaveBeenCalledTimes(1)
    expect(releaseSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('none')

    wrapper.unmount()
  })

  it('seamlessly renders soft RCAS without spawning Worker when clarityLevel=ai on unsupported hardware', async () => {
    const gpuMock = createMockWebGpuDevice()
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          features: new Set<string>(), // NO shader-f16
          requestDevice: vi.fn<() => Promise<typeof gpuMock.device>>(async () => gpuMock.device),
        })),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      id: string,
    ) {
      if (id === 'webgpu') {
        return {
          configure: mockVoid(),
          unconfigure: mockVoid(),
          getCurrentTexture: vi.fn<() => { createView: ReturnType<typeof mockObj> }>(() => ({
            createView: mockObj(),
          })),
        } as unknown as GPUCanvasContext
      }
      return null
    } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const runtime = getSharedRcasRuntime()
    const renderSpy = vi.spyOn(runtime, 'render')
    const upscaler = getSharedTileUpscaler()
    const upscaleSpy = vi.spyOn(upscaler, 'upscale')

    // Case 1: aiUpscaleSupported is false (saved 'ai' preference opened on unsupported device)
    useZoomClarity().setAiUpscaleSupported(false)
    const img = createReadyImage(800, 1200)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'ai',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport({ viewportWidth: 800, viewportHeight: 1000 }),
        sourceImage: img,
      },
    })

    await flushAsync()
    expect(renderSpy).toHaveBeenCalledTimes(1)
    expect(renderSpy.mock.calls[0]?.[0].level).toBe('soft')
    expect(upscaleSpy).not.toHaveBeenCalled()
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('rcas')
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('idle')

    // Case 2: capability flag flips true while actual supportsWebGpuF16() probes false -> stays on Stage 1 RCAS with 'fallback'
    useZoomClarity().setAiUpscaleSupported(true)
    await flushAsync()
    expect(upscaleSpy).not.toHaveBeenCalled()
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('rcas')
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('fallback')

    wrapper.unmount()
  })

  it('marks Worker upscaler idle (two-stage grace) on off-screen & unmount, maps tile-budget-exceeded to fallback, and resets status/stage on webglcontextlost', async () => {
    const origIo = globalThis.IntersectionObserver
    let ioCallback: IntersectionObserverCallback | null = null
    class TrackingIO {
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = cb
      }
      observe = mockVoid()
      disconnect = mockVoid()
      unobserve = mockVoid()
    }
    ;(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = TrackingIO

    try {
      Object.defineProperty(navigator, 'gpu', {
        value: {
          requestAdapter: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
            features: new Set(['shader-f16']),
          })),
        },
        configurable: true,
      })
      ;(globalThis as { Worker?: unknown }).Worker = class {}
      ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {}
      globalThis.createImageBitmap = vi.fn<
        () => Promise<ImageBitmap>
      >() as unknown as typeof createImageBitmap

      useZoomClarity().setAiUpscaleSupported(true)

      const gl = createMockWebGL2()
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
        this: HTMLCanvasElement,
        id: string,
      ) {
        return id === 'webgl2' ? (gl as unknown as WebGL2RenderingContext) : null
      } as unknown as typeof HTMLCanvasElement.prototype.getContext)

      const upscaler = getSharedTileUpscaler()
      const upscaleSpy = vi
        .spyOn(upscaler, 'upscale')
        .mockImplementationOnce(async (req) => {
          req.onStatus?.('processing')
          return { ok: false, skipped: true, reason: 'tile-budget-exceeded' }
        })
        .mockImplementationOnce(
          (req) =>
            new Promise(() => {
              req.onStatus?.('processing')
            }),
        )
      const releaseSpy = vi.spyOn(upscaler, 'releaseSession')
      const markIdleSpy = vi.spyOn(upscaler, 'markIdle')

      const img = createReadyImage(800, 1200)
      const wrapper = mount(ZoomClarityCanvas, {
        props: {
          clarityLevel: 'ai',
          active: true,
          pageIndex: 1,
          settledViewport: makeViewport({ viewportWidth: 800, viewportHeight: 1000 }),
          sourceImage: img,
        },
      })

      await flushAsync()
      // tile-budget-exceeded must transition status from 'processing' -> 'fallback' (never stuck!)
      expect(useZoomClarity().aiUpscaleStatus.value).toBe('fallback')
      expect(wrapper.find('canvas').attributes('data-stage')).toBe('rcas')

      // webglcontextlost must also reset activeStage -> 'none'
      const canvasEl = wrapper.find('canvas').element
      canvasEl.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
      await nextTick()
      expect(wrapper.find('canvas').attributes('data-stage')).toBe('none')

      // Re-trigger via viewport change into an in-flight 'processing' state, then scroll off-screen
      await wrapper.setProps({
        settledViewport: makeViewport({
          panX: 10,
          srcRect: { sx: 0.15, sy: 0.1, sw: 0.4, sh: 0.4 },
          viewportWidth: 800,
          viewportHeight: 1000,
        }),
      } as Record<string, unknown>)
      await flushAsync()
      expect(upscaleSpy).toHaveBeenCalledTimes(2)
      expect(useZoomClarity().aiUpscaleStatus.value).toBe('processing')

      ioCallback!(
        [{ isIntersecting: false } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      )
      await nextTick()
      expect(useZoomClarity().aiUpscaleStatus.value).toBe('idle')
      expect(markIdleSpy).toHaveBeenCalledTimes(1)
      expect(releaseSpy).not.toHaveBeenCalled()

      // Unmounting while active=true (production v-if path) MUST call markIdle() (preserving warm ORT session)
      wrapper.unmount()
      expect(markIdleSpy).toHaveBeenCalledTimes(2)
      expect(releaseSpy).not.toHaveBeenCalled()
    } finally {
      ;(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = origIo
    }
  })

  it('sizes WebGPU canvas non-zero BEFORE context.configure() and calls unconfigure() BEFORE zeroing dimensions on both render and renderBitmap', async () => {
    const gpuMock = createMockWebGpuDevice()
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          features: new Set(['shader-f16']),
          requestDevice: vi.fn<() => Promise<typeof gpuMock.device>>(async () => gpuMock.device),
        })),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })

    const canvas = document.createElement('canvas')
    canvas.width = 0
    canvas.height = 0

    const configureDims: Array<{ w: number; h: number }> = []
    const unconfigureDims: Array<{ w: number; h: number }> = []
    const mockWebGpuCtx = {
      configure: vi.fn<() => void>(() => {
        configureDims.push({ w: canvas.width, h: canvas.height })
      }),
      unconfigure: vi.fn<() => void>(() => {
        unconfigureDims.push({ w: canvas.width, h: canvas.height })
      }),
      getCurrentTexture: vi.fn<() => { createView: ReturnType<typeof mockObj> }>(() => ({
        createView: mockObj(),
      })),
    }
    vi.spyOn(canvas, 'getContext').mockImplementation((id: string) =>
      id === 'webgpu' ? (mockWebGpuCtx as unknown as GPUCanvasContext) : null,
    )

    const runtime = getSharedRcasRuntime()
    const img = createReadyImage(800, 1200)

    // 1. Stage 1 RCAS starting from a 0x0 canvas must resize BEFORE configure()
    const rcasRes = await runtime.render({
      canvas,
      image: img,
      level: 'soft',
      uvRect: { sx: 0, sy: 0, sw: 0.5, sh: 0.5 },
      targetWidth: 640,
      targetHeight: 800,
    })
    expect(rcasRes).toEqual({ ok: true, backend: 'webgpu' })
    expect(configureDims).toEqual([{ w: 640, h: 800 }])

    // 2. releaseCanvas must call unconfigure() WHILE canvas still has non-zero dimensions, THEN zero it
    runtime.releaseCanvas(canvas)
    expect(unconfigureDims).toEqual([{ w: 640, h: 800 }])
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)

    // 3. Stage 2 standalone renderBitmap starting from 0x0 canvas must ALSO resize BEFORE configure()
    const bmpRes = await runtime.renderBitmap({
      canvas,
      bitmap: { width: 800, height: 1000, close: mockVoid() } as unknown as ImageBitmap,
      uvRect: { sx: 0, sy: 0, sw: 1, sh: 1 },
      targetWidth: 720,
      targetHeight: 900,
    })
    expect(bmpRes).toEqual({ ok: true, backend: 'webgpu' })
    expect(configureDims).toEqual([
      { w: 640, h: 800 },
      { w: 720, h: 900 },
    ])

    // 4. destroy() must unconfigure tracked WebGPU canvases cleanly and clear pending shrink timers
    vi.useFakeTimers()
    try {
      const onBackingShrunk = mockVoid()
      const shrunkRes = await runtime.renderBitmap({
        canvas,
        bitmap: { width: 800, height: 1000, close: mockVoid() } as unknown as ImageBitmap,
        uvRect: { sx: 0, sy: 0, sw: 1, sh: 1 },
        targetWidth: 400,
        targetHeight: 500,
        onBackingShrunk,
      })
      expect(shrunkRes).toEqual({ ok: true, backend: 'webgpu' })

      runtime.destroy()
      expect(unconfigureDims).toEqual([
        { w: 640, h: 800 },
        { w: 720, h: 900 },
      ])

      // Advancing past hysteresis window MUST NOT fire onBackingShrunk after destroy()
      vi.advanceTimersByTime(1500)
      expect(onBackingShrunk).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not overwrite aiUpscaleStatus to ready and evicts cached bitmap when clarityLevel switches from ai to soft mid-renderBitmap', async () => {
    const gpuMock = createMockWebGpuDevice()
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          features: new Set(['shader-f16']),
          requestDevice: vi.fn<() => Promise<typeof gpuMock.device>>(async () => gpuMock.device),
        })),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })
    ;(globalThis as { Worker?: unknown }).Worker = class {}
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {}
    globalThis.createImageBitmap = vi.fn<
      () => Promise<ImageBitmap>
    >() as unknown as typeof createImageBitmap

    useZoomClarity().setAiUpscaleSupported(true)

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      id: string,
    ) {
      if (id === 'webgpu') {
        return {
          configure: mockVoid(),
          unconfigure: mockVoid(),
          getCurrentTexture: vi.fn<() => { createView: ReturnType<typeof mockObj> }>(() => ({
            createView: mockObj(),
          })),
        } as unknown as GPUCanvasContext
      }
      return null
    } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const runtime = getSharedRcasRuntime()
    let resolveRenderBitmap!: (res: { ok: true; backend: 'webgpu' }) => void
    const renderBitmapSpy = vi.spyOn(runtime, 'renderBitmap').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRenderBitmap = resolve
        }),
    )
    const clearCachedBitmapSpy = vi.spyOn(runtime, 'clearCachedBitmap')

    const upscaler = getSharedTileUpscaler()
    vi.spyOn(upscaler, 'upscale').mockResolvedValueOnce({
      ok: true,
      bitmap: { width: 1600, height: 2400, close: mockVoid() } as unknown as ImageBitmap,
      localUvRect: { sx: 0, sy: 0.2, sw: 1, sh: 0.6 },
      coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
      mode: 'full-page',
      tileCount: 24,
    })

    const img = createReadyImage(800, 1200)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'ai',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport({ viewportWidth: 800, viewportHeight: 1000 }),
        sourceImage: img,
      },
    })

    await vi.waitFor(() => {
      expect(renderBitmapSpy).toHaveBeenCalledTimes(1)
    })

    // Switch clarityLevel from 'ai' -> 'soft' while renderBitmap() is still pending
    await wrapper.setProps({ clarityLevel: 'soft' } as Record<string, unknown>)
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('idle')

    resolveRenderBitmap({ ok: true, backend: 'webgpu' })
    await flushAsync()

    // Status MUST remain 'idle', cached bitmap evicted, and canvas stays on Stage 1 RCAS
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('idle')
    expect(clearCachedBitmapSpy).toHaveBeenCalled()
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('rcas')

    wrapper.unmount()
  })

  it('never leaves aiUpscaleStatus stuck on processing when Stage 2 is preempted, skipped, or rejects', async () => {
    const gpuMock = createMockWebGpuDevice()
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          features: new Set(['shader-f16']),
          requestDevice: vi.fn<() => Promise<typeof gpuMock.device>>(async () => gpuMock.device),
        })),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })
    ;(globalThis as { Worker?: unknown }).Worker = class {}
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {}
    globalThis.createImageBitmap = vi.fn<
      () => Promise<ImageBitmap>
    >() as unknown as typeof createImageBitmap

    useZoomClarity().setAiUpscaleSupported(true)

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      id: string,
    ) {
      if (id === 'webgpu') {
        return {
          configure: mockVoid(),
          unconfigure: mockVoid(),
          getCurrentTexture: vi.fn<() => { createView: ReturnType<typeof mockObj> }>(() => ({
            createView: mockObj(),
          })),
        } as unknown as GPUCanvasContext
      }
      return null
    } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const upscaler = getSharedTileUpscaler()
    let firstSignal: AbortSignal | undefined
    const upscaleSpy = vi
      .spyOn(upscaler, 'upscale')
      // Call 1: enters processing and stays pending until preempted by panning outside viewport-crop coverage
      .mockImplementationOnce(
        (req) =>
          new Promise(() => {
            firstSignal = req.signal
            req.onStatus?.('processing')
          }),
      )
      // Call 2: after panning outside coverage, enters processing then returns generic skipped reason
      .mockImplementationOnce(async (req) => {
        req.onStatus?.('processing')
        return { ok: false, skipped: true, reason: 'image-not-ready' }
      })
      // Call 3: enters processing then rejects unexpectedly
      .mockImplementationOnce(async (req) => {
        req.onStatus?.('processing')
        throw new Error('unexpected-upscaler-crash')
      })

    // Tall webtoon (800x12000) uses viewport-crop so panning far outside overscan preempts in-flight SR
    const img = createReadyImage(800, 12000)
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'ai',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport({
          srcRect: { sx: 0, sy: 0.02, sw: 0.5, sh: 0.05 },
          viewportWidth: 800,
          viewportHeight: 1000,
        }),
        sourceImage: img,
      },
    })

    await flushAsync()
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('processing')
    expect(firstSignal?.aborted).toBe(false)

    // Pan outside viewport-crop coverage preempts call 1 and triggers call 2 -> generic skipped MUST clear processing to idle
    await wrapper.setProps({
      settledViewport: makeViewport({
        panY: -400,
        srcRect: { sx: 0, sy: 0.45, sw: 0.5, sh: 0.05 },
        viewportWidth: 800,
        viewportHeight: 1000,
      }),
    } as Record<string, unknown>)
    await flushAsync()
    expect(firstSignal?.aborted).toBe(true)
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('idle')

    // Pan again triggers call 3 -> unexpected rejection MUST transition to fallback (never stuck)
    await wrapper.setProps({
      settledViewport: makeViewport({
        panY: -800,
        srcRect: { sx: 0, sy: 0.85, sw: 0.5, sh: 0.05 },
        viewportWidth: 800,
        viewportHeight: 1000,
      }),
    } as Record<string, unknown>)
    await flushAsync()
    expect(upscaleSpy).toHaveBeenCalledTimes(3)
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('fallback')

    wrapper.unmount()
  })

  it('keeps in-flight full-page SR alive across consecutive pans, updates Stage 1 RCAS smoothly, presents latest activeSrcRect UV on completion, and reprojects in 0ms thereafter', async () => {
    const gpuMock = createMockWebGpuDevice()
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          features: new Set(['shader-f16']),
          requestDevice: vi.fn<() => Promise<typeof gpuMock.device>>(async () => gpuMock.device),
        })),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })
    ;(globalThis as { Worker?: unknown }).Worker = class {}
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {}
    globalThis.createImageBitmap = vi.fn<
      () => Promise<ImageBitmap>
    >() as unknown as typeof createImageBitmap

    useZoomClarity().setAiUpscaleSupported(true)

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      id: string,
    ) {
      if (id === 'webgpu') {
        return {
          configure: mockVoid(),
          unconfigure: mockVoid(),
          getCurrentTexture: vi.fn<() => { createView: ReturnType<typeof mockObj> }>(() => ({
            createView: mockObj(),
          })),
        } as unknown as GPUCanvasContext
      }
      return null
    } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const runtime = getSharedRcasRuntime()
    const renderSpy = vi.spyOn(runtime, 'render')
    const renderBitmapSpy = vi.spyOn(runtime, 'renderBitmap')

    const upscaler = getSharedTileUpscaler()
    let resolveSr!: (val: Awaited<ReturnType<typeof upscaler.upscale>>) => void
    let inFlightSignal: AbortSignal | undefined
    const upscaleSpy = vi.spyOn(upscaler, 'upscale').mockImplementation(
      (req) =>
        new Promise((resolve) => {
          inFlightSignal = req.signal
          req.onStatus?.('processing')
          resolveSr = resolve
        }),
    )

    // 1351x1920 desktop comic page (54 tiles) -> full-page SR on desktop 8192 GPU
    const img = createReadyImage(1351, 1920)
    const initialRect = { sx: 0.0, sy: 0.05, sw: 0.45, sh: 0.35 }
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'ai',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport({
          viewportWidth: 900,
          viewportHeight: 1000,
          srcRect: initialRect,
        }),
        sourceImage: img,
      },
    })

    await flushAsync()
    expect(renderSpy).toHaveBeenCalledTimes(1)
    expect(upscaleSpy).toHaveBeenCalledTimes(1)
    expect(upscaleSpy.mock.calls[0]?.[0].cropPlan?.mode).toBe('full-page')
    expect(inFlightSignal?.aborted).toBe(false)
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('rcas')
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('processing')

    // Consecutive pan #1 while full-page SR is still in flight: MUST NOT abort/restart Worker, Stage 1 RCAS updates smoothly
    const pan1Rect = { sx: 0.25, sy: 0.3, sw: 0.45, sh: 0.35 }
    await wrapper.setProps({
      settledViewport: makeViewport({
        viewportWidth: 900,
        viewportHeight: 1000,
        panX: -120,
        panY: -180,
        srcRect: pan1Rect,
      }),
    } as Record<string, unknown>)
    await flushAsync()

    expect(inFlightSignal?.aborted).toBe(false)
    expect(upscaleSpy).toHaveBeenCalledTimes(1)
    expect(renderSpy).toHaveBeenCalledTimes(2)
    expect(renderSpy.mock.calls[1]?.[0].uvRect).toEqual(pan1Rect)
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('rcas')
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('processing')

    // Consecutive pan #2 while full-page SR is still in flight: still 1 Worker call, Stage 1 RCAS tracks latest pan
    const pan2Rect = { sx: 0.5, sy: 0.6, sw: 0.45, sh: 0.35 }
    await wrapper.setProps({
      settledViewport: makeViewport({
        viewportWidth: 900,
        viewportHeight: 1000,
        panX: -240,
        panY: -360,
        srcRect: pan2Rect,
      }),
    } as Record<string, unknown>)
    await flushAsync()

    expect(inFlightSignal?.aborted).toBe(false)
    expect(upscaleSpy).toHaveBeenCalledTimes(1)
    expect(renderSpy).toHaveBeenCalledTimes(3)
    expect(renderSpy.mock.calls[2]?.[0].uvRect).toEqual(pan2Rect)
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('rcas')
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('processing')

    // In-flight full-page SR completes (carrying the stale initialRect in localUvRect):
    // MUST compute UV dynamically from the latest panned pan2Rect and upgrade cleanly to stage='sr'
    const srBitmapClose = mockVoid()
    const srBitmap = {
      width: 2702,
      height: 3840,
      close: srBitmapClose,
    } as unknown as ImageBitmap

    resolveSr({
      ok: true,
      bitmap: srBitmap,
      localUvRect: initialRect,
      coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
      mode: 'full-page',
      tileCount: 54,
    })
    await flushAsync()

    expect(upscaleSpy).toHaveBeenCalledTimes(1)
    expect(srBitmapClose).toHaveBeenCalledTimes(1)
    expect(renderBitmapSpy).toHaveBeenCalledTimes(1)
    expect(renderBitmapSpy.mock.calls[0]?.[0].uvRect).toEqual(pan2Rect)
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('sr')
    expect(wrapper.find('.zoom-clarity-layer').classes()).toContain('is-visible')
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('ready')

    // Pan #3 after completion: pure 0ms cached UV re-projection (zero Worker calls, zero RCAS re-runs)
    const pan3Rect = { sx: 0.15, sy: 0.2, sw: 0.45, sh: 0.35 }
    const cachedKey = renderBitmapSpy.mock.calls[0]?.[0].cacheKey
    await wrapper.setProps({
      settledViewport: makeViewport({
        viewportWidth: 900,
        viewportHeight: 1000,
        panX: -60,
        panY: -90,
        srcRect: pan3Rect,
      }),
    } as Record<string, unknown>)
    expect((wrapper.vm as unknown as { frameCommitted: boolean }).frameCommitted).toBe(true)
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('sr')
    await flushAsync()

    expect(upscaleSpy).toHaveBeenCalledTimes(1)
    expect(renderSpy).toHaveBeenCalledTimes(3)
    expect(renderBitmapSpy).toHaveBeenCalledTimes(2)
    expect(renderBitmapSpy.mock.calls[1]?.[0]).toMatchObject({
      bitmap: null,
      cacheKey: cachedKey,
      uvRect: pan3Rect,
    })
    expect(wrapper.find('canvas').attributes('data-stage')).toBe('sr')
    expect(useZoomClarity().aiUpscaleStatus.value).toBe('ready')

    wrapper.unmount()
  })

  it('destroys late-acquired GPUDevice when destroySharedRcasRuntime() runs while requestDevice() is still pending', async () => {
    destroySharedRcasRuntime()

    let resolveDevice!: (device: GPUDevice) => void
    const pendingDevice = new Promise<GPUDevice>((resolve) => {
      resolveDevice = resolve
    })
    const destroyDeviceSpy = mockVoid()
    const fakeDevice = {
      limits: { maxTextureDimension2D: 8192 },
      addEventListener: mockVoid(),
      removeEventListener: mockVoid(),
      destroy: destroyDeviceSpy,
      pushErrorScope: mockVoid(),
      popErrorScope: vi.fn<() => Promise<null>>(async () => null),
      lost: new Promise<never>(() => {}),
    } as unknown as GPUDevice

    const origGpuDescriptor = Object.getOwnPropertyDescriptor(navigator, 'gpu')
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: vi.fn<() => Promise<{ requestDevice: () => Promise<GPUDevice> }>>(
          async () => ({
            requestDevice: () => pendingDevice,
          }),
        ),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    })

    try {
      const runtime = getSharedRcasRuntime()
      const canvas = document.createElement('canvas')
      const img = createReadyImage(800, 1200)
      const renderPromise = runtime.render({
        canvas,
        image: img,
        level: 'soft',
        targetWidth: 800,
        targetHeight: 1200,
      })

      await Promise.resolve()
      await Promise.resolve()

      // Destroy runtime BEFORE requestDevice() resolves
      destroySharedRcasRuntime()
      resolveDevice(fakeDevice)

      const res = await renderPromise
      expect(res.ok).toBe(false)
      expect(destroyDeviceSpy).toHaveBeenCalledTimes(1)
    } finally {
      if (origGpuDescriptor) {
        Object.defineProperty(navigator, 'gpu', origGpuDescriptor)
      } else {
        delete (navigator as { gpu?: unknown }).gpu
      }
      destroySharedRcasRuntime()
    }
  })

  it('prefers un-transformed clientWidth/clientHeight over scale(0.4) getBoundingClientRect on zoom enter and evicts source texture on full-page SR upload', async () => {
    useZoomClarity().setAiUpscaleSupported(true)

    const runtime = getSharedRcasRuntime()
    const upscaler = getSharedTileUpscaler()
    const renderSpy = vi.spyOn(runtime, 'render').mockResolvedValue({ ok: true, backend: 'webgpu' })
    const renderBitmapSpy = vi
      .spyOn(runtime, 'renderBitmap')
      .mockResolvedValue({ ok: true, backend: 'webgpu' })
    const clearCachedBitmapSpy = vi.spyOn(runtime, 'clearCachedBitmap')
    const upscaleSpy = vi.spyOn(upscaler, 'upscale').mockResolvedValue({
      ok: true,
      bitmap: { width: 1600, height: 2400, close: mockVoid() } as unknown as ImageBitmap,
      localUvRect: { sx: 0, sy: 0, sw: 1, sh: 1 },
      coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
      mode: 'full-page',
      tileCount: 20,
    })

    const origGpuDescriptor = Object.getOwnPropertyDescriptor(navigator, 'gpu')
    const origWorker = (globalThis as { Worker?: unknown }).Worker
    const origOffscreenCanvas = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas
    const origCreateImageBitmap = (globalThis as { createImageBitmap?: unknown }).createImageBitmap
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: vi.fn<() => Promise<{ features: Set<string> }>>(async () => ({
          features: new Set(['shader-f16']),
        })),
      },
    })
    ;(globalThis as { Worker?: unknown }).Worker = class {}
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {}
    ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap =
      vi.fn<() => Promise<ImageBitmap>>()
    resetWebGpuF16SupportCache()

    try {
      const img = createReadyImage(800, 1200)
      const wrapper = mount(ZoomClarityCanvas, {
        props: {
          clarityLevel: 'ai',
          active: true,
          pageIndex: 1,
          sourceImage: img,
          settledViewport: makeViewport({
            viewportWidth: 1200,
            viewportHeight: 1600,
            srcRect: { sx: 0, sy: 0, sw: 1, sh: 1 },
          }),
        },
        attachTo: document.body,
      })

      // Simulate zoom-supersampled-enter CSS scale(0.4) animation:
      // clientWidth/clientHeight reflect true layout box (1000x1500), while getBoundingClientRect is shrunk to 0.4x (400x600)
      const host = wrapper.find('.zoom-clarity-layer').element as HTMLDivElement
      Object.defineProperty(host, 'clientWidth', { value: 1000, configurable: true })
      Object.defineProperty(host, 'clientHeight', { value: 1500, configurable: true })
      Object.defineProperty(host, 'getBoundingClientRect', {
        value: () => ({
          width: 400,
          height: 600,
          left: 0,
          top: 0,
          right: 400,
          bottom: 600,
          x: 0,
          y: 0,
          toJSON: () => {},
        }),
        configurable: true,
      })

      await flushAsync()

      expect(renderSpy).toHaveBeenCalled()
      const lastRenderReq = renderSpy.mock.calls.at(-1)?.[0]
      expect(lastRenderReq?.targetWidth).toBe(1000)
      expect(lastRenderReq?.targetHeight).toBe(1500)

      expect(upscaleSpy).toHaveBeenCalledTimes(1)
      expect(renderBitmapSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          evictSourceTexture: true,
        }),
      )

      // When Stage 2 presentation fails, clearCachedBitmap MUST be invoked to evict any uploaded GPU texture
      renderBitmapSpy.mockResolvedValueOnce({
        ok: false,
        backend: 'none',
        reason: 'webgl2-bitmap-error',
      })
      upscaleSpy.mockResolvedValueOnce({
        ok: true,
        bitmap: { width: 1600, height: 2400, close: mockVoid() } as unknown as ImageBitmap,
        localUvRect: { sx: 0, sy: 0, sw: 1, sh: 1 },
        coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
        mode: 'full-page',
        tileCount: 20,
      })
      await wrapper.setProps({
        settledViewport: makeViewport({
          viewportWidth: 1200,
          viewportHeight: 1600,
          srcRect: { sx: 0.1, sy: 0.1, sw: 0.8, sh: 0.8 },
        }),
      } as Record<string, unknown>)
      await flushAsync()

      expect(clearCachedBitmapSpy).toHaveBeenCalled()
      wrapper.unmount()
    } finally {
      if (origGpuDescriptor) {
        Object.defineProperty(navigator, 'gpu', origGpuDescriptor)
      } else {
        delete (navigator as { gpu?: unknown }).gpu
      }
      ;(globalThis as { Worker?: unknown }).Worker = origWorker
      ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = origOffscreenCanvas
      ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = origCreateImageBitmap
      resetWebGpuF16SupportCache()
    }
  })

  it('hides overlay to reveal native <img> when Stage 2 presentSrBitmap fails after replacing <canvas> or hitting silent-blank', async () => {
    useZoomClarity().setAiUpscaleSupported(true)

    const runtime = getSharedRcasRuntime()
    const upscaler = getSharedTileUpscaler()
    vi.spyOn(runtime, 'render').mockResolvedValue({ ok: true, backend: 'webgpu' })
    const renderBitmapSpy = vi
      .spyOn(runtime, 'renderBitmap')
      .mockResolvedValueOnce({
        ok: false,
        backend: 'none',
        needsCanvasReplacement: true,
        reason: 'webgpu-bitmap-error:oom',
      })
      .mockResolvedValueOnce({
        ok: false,
        backend: 'none',
        reason: 'webgl2-unavailable',
      })
    vi.spyOn(upscaler, 'upscale').mockResolvedValueOnce({
      ok: true,
      bitmap: { width: 1600, height: 2400, close: mockVoid() } as unknown as ImageBitmap,
      localUvRect: { sx: 0, sy: 0, sw: 1, sh: 1 },
      coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
      mode: 'full-page',
      tileCount: 20,
    })

    const origGpuDescriptor = Object.getOwnPropertyDescriptor(navigator, 'gpu')
    const origWorker = (globalThis as { Worker?: unknown }).Worker
    const origOffscreenCanvas = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas
    const origCreateImageBitmap = (globalThis as { createImageBitmap?: unknown }).createImageBitmap
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: vi.fn<() => Promise<{ features: Set<string> }>>(async () => ({
          features: new Set(['shader-f16']),
        })),
      },
    })
    ;(globalThis as { Worker?: unknown }).Worker = class {}
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {}
    ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap =
      vi.fn<() => Promise<ImageBitmap>>()
    resetWebGpuF16SupportCache()

    try {
      const img = createReadyImage(800, 1200)
      const wrapper = mount(ZoomClarityCanvas, {
        props: {
          clarityLevel: 'ai',
          active: true,
          pageIndex: 1,
          sourceImage: img,
          settledViewport: makeViewport({
            viewportWidth: 1000,
            viewportHeight: 1500,
            srcRect: { sx: 0, sy: 0, sw: 1, sh: 1 },
          }),
        },
        attachTo: document.body,
      })

      await flushAsync()

      expect(renderBitmapSpy).toHaveBeenCalledTimes(2)
      // Even though Stage 1 was 'rcas' before swap, the swapped blank canvas MUST be hidden so native <img> shows through
      expect((wrapper.vm as unknown as { frameCommitted: boolean }).frameCommitted).toBe(false)
      expect(wrapper.find('.zoom-clarity-layer').classes()).not.toContain('is-visible')
      expect(wrapper.find('canvas').attributes('data-stage')).toBe('none')
      expect(useZoomClarity().aiUpscaleStatus.value).toBe('fallback')
      expect(wrapper.emitted('fallback')?.at(-1)).toEqual(['webgl2-unavailable'])

      wrapper.unmount()
    } finally {
      if (origGpuDescriptor) {
        Object.defineProperty(navigator, 'gpu', origGpuDescriptor)
      } else {
        delete (navigator as { gpu?: unknown }).gpu
      }
      ;(globalThis as { Worker?: unknown }).Worker = origWorker
      ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = origOffscreenCanvas
      ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = origCreateImageBitmap
      resetWebGpuF16SupportCache()
    }
  })

  it('compiles WebGPU pipelines asynchronously with shared layout, reuses GPUTexture/GPUBindGroup on pan and same-size page switch, and keeps Safari WebGPU alive when HTMLImageElement copy throws TypeError', async () => {
    expect(RCAS_WGSL_SHADER).toContain('textureSampleLevel(')
    expect(RCAS_WGSL_SHADER).toContain('textureDimensions(')
    expect(RCAS_WGSL_SHADER).toContain('if (cubicWeight > 0.0)')
    expect(RCAS_GLSL_FRAG_SHADER).toContain('textureLod(')
    expect(RCAS_GLSL_FRAG_SHADER).toContain('textureSize(')
    expect(RCAS_GLSL_FRAG_SHADER).toContain('if (cubicWeight > 0.0)')

    const gpuMock = createMockWebGpuDevice()
    const createBindGroupLayout = mockObj()
    const createPipelineLayout = mockObj()
    const createRenderPipelineAsync = vi.fn<
      (
        desc: GPURenderPipelineDescriptor,
      ) => Promise<{ getBindGroupLayout: () => Record<string, unknown> }>
    >(async () => ({
      getBindGroupLayout: mockObj(),
    }))
    const fullDevice = {
      ...gpuMock.device,
      createBindGroupLayout,
      createPipelineLayout,
      createRenderPipelineAsync,
    }

    // Verify synchronous work closes error scopes in the same turn (zero microtask gap)
    let popsBeforeAwait = 0
    const syncScopeDevice = {
      pushErrorScope: vi.fn<(f: string) => void>(),
      popErrorScope: vi.fn<() => Promise<null>>(() => {
        popsBeforeAwait += 1
        return Promise.resolve(null)
      }),
    } as unknown as GPUDevice
    const scopePromise = runInWebGpuErrorScopes(syncScopeDevice, () => 42)
    expect(popsBeforeAwait).toBe(2)
    expect(await scopePromise).toEqual({ ok: true, value: 42 })

    // Simulate Safari / iOS 27.3 WebGPU rejecting HTMLImageElement directly in copyExternalImageToTexture
    const copySources: unknown[] = []
    fullDevice.queue.copyExternalImageToTexture.mockImplementation((rawSrc: unknown) => {
      const src = rawSrc as { source: unknown }
      copySources.push(src.source)
      if (src.source instanceof HTMLImageElement) {
        throw new TypeError('HTMLImageElement is not supported by copyExternalImageToTexture')
      }
    })

    const origCreateElement = document.createElement.bind(document)
    const drawImageSpy = mockVoid()
    const createElSpy = vi.spyOn(document, 'createElement').mockImplementation(((
      tag: string,
      options?: ElementCreationOptions,
    ) => {
      const el = origCreateElement(tag, options)
      if (tag === 'canvas') {
        const canvasEl = el as HTMLCanvasElement
        const origGetCtx = canvasEl.getContext.bind(canvasEl)
        vi.spyOn(canvasEl, 'getContext').mockImplementation(((id: string) => {
          if (id === '2d') {
            return {
              imageSmoothingEnabled: true,
              imageSmoothingQuality: 'low',
              drawImage: drawImageSpy,
            } as unknown as CanvasRenderingContext2D
          }
          return origGetCtx(id as '2d')
        }) as unknown as HTMLCanvasElement['getContext'])
      }
      return el
    }) as typeof document.createElement)

    const bitmapCloseSpy = mockVoid()
    const fakeCropBitmap = {
      width: 800,
      height: 1200,
      close: bitmapCloseSpy,
    } as unknown as ImageBitmap
    globalThis.createImageBitmap = vi.fn<() => Promise<ImageBitmap>>(
      async () => fakeCropBitmap,
    ) as unknown as typeof createImageBitmap

    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          features: new Set(['shader-f16']),
          requestDevice: vi.fn<() => Promise<typeof fullDevice>>(async () => fullDevice),
        })),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })

    const canvas = origCreateElement('canvas')
    vi.spyOn(canvas, 'getContext').mockImplementation((id: string) =>
      id === 'webgpu'
        ? ({
            configure: mockVoid(),
            unconfigure: mockVoid(),
            getCurrentTexture: vi.fn<() => { createView: ReturnType<typeof mockObj> }>(() => ({
              createView: mockObj(),
            })),
          } as unknown as GPUCanvasContext)
        : null,
    )

    try {
      const runtime = getSharedRcasRuntime()
      const img1 = createReadyImage(800, 1200, '/api/library/jm/1/pages/1/file')

      // Frame 1: Safari TypeError on HTMLImageElement transparently falls back to 2D scratch canvas and STAYS on WebGPU
      const res1 = await runtime.render({
        canvas,
        image: img1,
        level: 'soft',
        uvRect: { sx: 0, sy: 0, sw: 0.5, sh: 0.5 },
        targetWidth: 600,
        targetHeight: 800,
      })
      expect(res1).toEqual({ ok: true, backend: 'webgpu' })
      expect(createBindGroupLayout).toHaveBeenCalledTimes(1)
      expect(createPipelineLayout).toHaveBeenCalledTimes(1)
      expect(createRenderPipelineAsync).toHaveBeenCalledTimes(2)
      expect(drawImageSpy).toHaveBeenCalledTimes(1)
      expect(fullDevice.createTexture).toHaveBeenCalledTimes(1)
      expect(fullDevice.createBindGroup).toHaveBeenCalledTimes(1)

      // Frame 2: Pan on same image -> 0 extra texture, 0 extra bindGroup, 0 extra copy!
      const copyCountAfterFrame1 = copySources.length
      const res2 = await runtime.render({
        canvas,
        image: img1,
        level: 'soft',
        uvRect: { sx: 0.25, sy: 0.25, sw: 0.5, sh: 0.5 },
        targetWidth: 600,
        targetHeight: 800,
      })
      expect(res2).toEqual({ ok: true, backend: 'webgpu' })
      expect(fullDevice.createTexture).toHaveBeenCalledTimes(1)
      expect(fullDevice.createBindGroup).toHaveBeenCalledTimes(1)
      expect(copySources.length).toBe(copyCountAfterFrame1)

      // Frame 3: Same-size page 2 (800x1200) -> reuses GPUTexture & GPUBindGroup in-place, uploads via createImageBitmap & closes it!
      const img2 = createReadyImage(800, 1200, '/api/library/jm/1/pages/2/file')
      const res3 = await runtime.render({
        canvas,
        image: img2,
        level: 'sharp',
        uvRect: { sx: 0, sy: 0, sw: 0.5, sh: 0.5 },
        targetWidth: 600,
        targetHeight: 800,
      })
      expect(res3).toEqual({ ok: true, backend: 'webgpu' })
      expect(fullDevice.createTexture).toHaveBeenCalledTimes(1)
      expect(fullDevice.createBindGroup).toHaveBeenCalledTimes(1)
      expect(copySources.at(-1)).toBe(fakeCropBitmap)
      expect(bitmapCloseSpy).toHaveBeenCalledTimes(1)
    } finally {
      createElSpy.mockRestore()
    }
  })

  it('reuses WebGL2 texture via texSubImage2D, skips redundant GL state on pan, and invokes WEBGL_lose_context only on permanent unmount', async () => {
    Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true })
    const loseContextSpy = mockVoid()
    const texSubImage2DSpy = mockVoid()
    const mockGl = {
      ...createMockWebGL2(),
      texSubImage2D: texSubImage2DSpy,
      getExtension: vi.fn<(name: string) => { loseContext: typeof loseContextSpy } | null>((name) =>
        name === 'WEBGL_lose_context' ? { loseContext: loseContextSpy } : null,
      ),
    }

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      id: string,
    ) {
      return id === 'webgl2' ? (mockGl as unknown as WebGL2RenderingContext) : null
    } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const origIo = globalThis.IntersectionObserver
    let ioCallback: IntersectionObserverCallback | null = null
    class TrackingIO {
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = cb
      }
      observe = mockVoid()
      disconnect = mockVoid()
      unobserve = mockVoid()
    }
    ;(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = TrackingIO

    try {
      const img1 = createReadyImage(800, 1200, '/api/library/jm/1/pages/1/file')
      const img2 = createReadyImage(800, 1200, '/api/library/jm/1/pages/2/file')
      const wrapper = mount(ZoomClarityCanvas, {
        props: {
          clarityLevel: 'soft',
          active: true,
          pageIndex: 1,
          settledViewport: makeViewport({ srcRect: { sx: 0, sy: 0.1, sw: 0.5, sh: 0.5 } }),
          sourceImage: img1,
        },
      })

      await flushAsync()
      expect(mockGl.useProgram).toHaveBeenCalledTimes(1)
      expect(mockGl.uniform1i).toHaveBeenCalledTimes(1)
      expect(mockGl.texImage2D).toHaveBeenCalledTimes(1)
      expect(texSubImage2DSpy).toHaveBeenCalledTimes(0)

      // Pan on same image -> 0 extra useProgram / viewport / texImage2D / texSubImage2D
      await wrapper.setProps({
        settledViewport: makeViewport({ srcRect: { sx: 0.2, sy: 0.2, sw: 0.5, sh: 0.5 } }),
      } as Record<string, unknown>)
      await flushAsync()
      expect(mockGl.useProgram).toHaveBeenCalledTimes(1)
      expect(mockGl.viewport).toHaveBeenCalledTimes(1)
      expect(mockGl.texImage2D).toHaveBeenCalledTimes(1)
      expect(texSubImage2DSpy).toHaveBeenCalledTimes(0)

      // Same-size page switch -> in-place texSubImage2D (no texImage2D reallocation)
      await wrapper.setProps({ sourceImage: img2 } as Record<string, unknown>)
      await flushAsync()
      expect(mockGl.texImage2D).toHaveBeenCalledTimes(1)
      expect(texSubImage2DSpy).toHaveBeenCalledTimes(1)

      // Temporary off-screen eviction MUST NOT call loseContext so same <canvas> can resume
      ioCallback!(
        [{ isIntersecting: false } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      )
      await nextTick()
      expect(loseContextSpy).not.toHaveBeenCalled()

      // Resume on screen, then permanent unmount MUST invoke loseContext to free browser WebGL context slot
      ioCallback!(
        [{ isIntersecting: true } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      )
      await flushAsync()
      expect(loseContextSpy).not.toHaveBeenCalled()

      wrapper.unmount()
      expect(loseContextSpy).toHaveBeenCalledTimes(1)
    } finally {
      ;(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = origIo
    }
  })

  it('rejects 4096x4096 exact WebKit limit from full-image upload and surfaces popErrorScope rejections', async () => {
    const region = computeSourceUploadRegion(
      4096,
      4096,
      { sx: 0, sy: 0, sw: 1, sh: 1 },
      MAX_CANVAS_DIMENSION,
    )
    expect(region.isFullImage).toBe(false)
    expect(region.uploadW * region.uploadH).toBeLessThan(IOS_SAFE_MAX_CANVAS_PIXELS)

    const fakeDevice = {
      pushErrorScope: mockVoid(),
      popErrorScope: vi
        .fn<() => Promise<GPUError | null>>()
        .mockRejectedValue(new Error('scope-imbalance')),
    } as unknown as GPUDevice
    const scopeRes = await runInWebGpuErrorScopes(fakeDevice, () => 'ok')
    expect(scopeRes).toEqual({ ok: false, error: 'scope-imbalance', isOom: false })
  })

  it('returns failure on destroy during popErrorScope and prevents WebGPU non-fatal bitmap rejection from binding WebGL2', async () => {
    let popDeferred: PromiseWithResolvers<GPUError | null> | null = null
    let popCalls = 0
    const gpuMock = createMockWebGpuDevice({
      popErrorScope: () => {
        popCalls += 1
        // 1 & 2: pipeline setup; 3: first render validation pop
        if (popCalls === 3) {
          popDeferred = Promise.withResolvers<GPUError | null>()
          return popDeferred.promise
        }
        return Promise.resolve(null)
      },
    })
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          features: new Set(['shader-f16']),
          requestDevice: vi.fn<() => Promise<typeof gpuMock.device>>(async () => gpuMock.device),
        })),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })

    const requestedContexts: string[] = []
    const canvas = document.createElement('canvas')
    vi.spyOn(canvas, 'getContext').mockImplementation((id: string) => {
      requestedContexts.push(id)
      if (id === 'webgpu') {
        return {
          configure: mockVoid(),
          unconfigure: mockVoid(),
          getCurrentTexture: vi.fn<() => { createView: ReturnType<typeof mockObj> }>(() => ({
            createView: mockObj(),
          })),
        } as unknown as GPUCanvasContext
      }
      return null
    })

    // 1. Oversized bitmap while WebGPU is healthy must NOT fall through to WebGL2
    const runtime = getSharedRcasRuntime()
    const oversizedBitmap = {
      width: 9000,
      height: 9000,
      close: mockVoid(),
    } as unknown as ImageBitmap
    const bmpRes = await runtime.renderBitmap({
      canvas,
      bitmap: oversizedBitmap,
      cacheKey: 'too-big',
      uvRect: { sx: 0, sy: 0, sw: 1, sh: 1 },
      targetWidth: 400,
      targetHeight: 400,
    })
    expect(bmpRes).toEqual({
      ok: false,
      backend: 'none',
      reason: 'bitmap-exceeds-max-texture',
    })
    expect(requestedContexts).not.toContain('webgl2')

    // 2. Runtime destroyed while awaiting popErrorScope must return ok: false
    const renderPromise = runtime.render({
      canvas,
      image: createReadyImage(800, 1200),
      level: 'soft',
      uvRect: { sx: 0, sy: 0, sw: 0.5, sh: 0.5 },
      targetWidth: 400,
      targetHeight: 600,
    })
    await flushAsync()
    destroySharedRcasRuntime()
    popDeferred!.resolve(null)
    const renderRes = await renderPromise
    expect(renderRes.ok).toBe(false)
    expect(renderRes.reason).toBe('runtime-destroyed')
  })

  it('caches Worker-encoded Blob via onEncodedCache, bypasses Worker on remount cache hit (ignoring ?retry=), and blocks writes after session switch', async () => {
    const gpuMock = createMockWebGpuDevice()
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          features: new Set(['shader-f16']),
          requestDevice: vi.fn<() => Promise<typeof gpuMock.device>>(async () => gpuMock.device),
        })),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })
    ;(globalThis as { Worker?: unknown }).Worker = class {}
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {}

    const decodedBitmapClose = mockVoid()
    const decodedBitmap = {
      width: 1416,
      height: 2000,
      close: decodedBitmapClose,
    } as unknown as ImageBitmap
    const createBitmapSpy = vi.fn<(source: ImageBitmapSource) => Promise<ImageBitmap>>(
      async () => decodedBitmap,
    )
    globalThis.createImageBitmap = createBitmapSpy as unknown as typeof createImageBitmap

    useZoomClarity().setAiUpscaleSupported(true)

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      id: string,
    ) {
      if (id === 'webgpu') {
        return {
          configure: mockVoid(),
          unconfigure: mockVoid(),
          getCurrentTexture: vi.fn<() => { createView: ReturnType<typeof mockObj> }>(() => ({
            createView: mockObj(),
          })),
        } as unknown as GPUCanvasContext
      }
      return null
    } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const cachedBlob = new Blob([new Uint8Array(2048)], { type: 'image/webp' })
    const srBitmap1 = {
      width: 1416,
      height: 2000,
      close: mockVoid(),
    } as unknown as ImageBitmap
    const srBitmap2 = {
      width: 1416,
      height: 2000,
      close: mockVoid(),
    } as unknown as ImageBitmap

    const upscaler = getSharedTileUpscaler()
    let capturedSecondCacheHook: ((blob: Blob) => void) | undefined
    const upscaleSpy = vi
      .spyOn(upscaler, 'upscale')
      .mockImplementationOnce(async (req) => {
        req.onStatus?.('processing')
        req.onEncodedCache?.(cachedBlob)
        return {
          ok: true,
          bitmap: srBitmap1,
          localUvRect: { sx: 0, sy: 0.1, sw: 0.5, sh: 0.4 },
          coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
          mode: 'full-page',
          tileCount: 15,
        }
      })
      .mockImplementationOnce(async (req) => {
        capturedSecondCacheHook = req.onEncodedCache
        return {
          ok: true,
          bitmap: srBitmap2,
          localUvRect: { sx: 0, sy: 0.1, sw: 0.5, sh: 0.4 },
          coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
          mode: 'full-page',
          tileCount: 15,
        }
      })

    const auth = useAuth()
    const origAuthenticated = auth.authenticated.value

    try {
      // 1. First mount misses srResultCache -> runs upscaler once and populates Blob LRU via onEncodedCache
      const img1 = createReadyImage(708, 1000, '/api/library/jm/1/pages/1/file?v=2&retry=1')
      const wrapper1 = mount(ZoomClarityCanvas, {
        props: {
          clarityLevel: 'ai',
          active: true,
          pageIndex: 1,
          settledViewport: makeViewport({
            viewportWidth: 800,
            viewportHeight: 1000,
            srcRect: { sx: 0, sy: 0.1, sw: 0.5, sh: 0.4 },
          }),
          sourceImage: img1,
        },
      })
      await flushAsync()
      expect(upscaleSpy).toHaveBeenCalledTimes(1)
      expect(wrapper1.find('canvas').attributes('data-stage')).toBe('sr')
      expect(getSrResultCacheStats().entries).toBe(1)
      wrapper1.unmount()

      // 2. Remount with same page (?retry=4 normalized away) -> hits Blob LRU with 0 extra Worker upscale calls
      const img1Retry = createReadyImage(708, 1000, '/api/library/jm/1/pages/1/file?v=2&retry=4')
      const wrapper2 = mount(ZoomClarityCanvas, {
        props: {
          clarityLevel: 'ai',
          active: true,
          pageIndex: 1,
          settledViewport: makeViewport({
            viewportWidth: 800,
            viewportHeight: 1000,
            srcRect: { sx: 0.2, sy: 0.3, sw: 0.5, sh: 0.4 },
          }),
          sourceImage: img1Retry,
        },
      })
      await flushAsync()
      expect(upscaleSpy).toHaveBeenCalledTimes(1)
      expect(createBitmapSpy).toHaveBeenCalledExactlyOnceWith(cachedBlob)
      expect(decodedBitmapClose).toHaveBeenCalledTimes(1)
      expect(wrapper2.find('canvas').attributes('data-stage')).toBe('sr')
      expect(useZoomClarity().aiUpscaleStatus.value).toBe('ready')
      wrapper2.unmount()

      // 3. Session identity changes before late onEncodedCache fires -> cache write is rejected
      clearSrResultCache()
      const img2 = createReadyImage(708, 1000, '/api/library/jm/1/pages/2/file?v=1')
      const wrapper3 = mount(ZoomClarityCanvas, {
        props: {
          clarityLevel: 'ai',
          active: true,
          pageIndex: 2,
          settledViewport: makeViewport({
            pageIndex: 2,
            viewportWidth: 800,
            viewportHeight: 1000,
            srcRect: { sx: 0, sy: 0.1, sw: 0.5, sh: 0.4 },
          }),
          sourceImage: img2,
        },
      })
      await flushAsync()
      expect(upscaleSpy).toHaveBeenCalledTimes(2)
      expect(typeof capturedSecondCacheHook).toBe('function')

      auth.authenticated.value = false
      capturedSecondCacheHook!(cachedBlob)
      expect(getSrResultCacheStats().entries).toBe(0)
      wrapper3.unmount()
    } finally {
      auth.authenticated.value = origAuthenticated
    }
  })

  it('recovers cleanly on visibilitychange hidden -> visible by rebinding fresh runtime and hitting srResultCache', async () => {
    const origVisDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    const gpuMock = createMockWebGpuDevice()
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          features: new Set(['shader-f16']),
          requestDevice: vi.fn<() => Promise<typeof gpuMock.device>>(async () => gpuMock.device),
        })),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      configurable: true,
    })
    ;(globalThis as { Worker?: unknown }).Worker = class {}
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {}

    const decodedBitmap = {
      width: 1416,
      height: 2000,
      close: mockVoid(),
    } as unknown as ImageBitmap
    const createBitmapSpy = vi.fn<(source: ImageBitmapSource) => Promise<ImageBitmap>>(
      async () => decodedBitmap,
    )
    globalThis.createImageBitmap = createBitmapSpy as unknown as typeof createImageBitmap

    useZoomClarity().setAiUpscaleSupported(true)

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      id: string,
    ) {
      if (id === 'webgpu') {
        return {
          configure: mockVoid(),
          unconfigure: mockVoid(),
          getCurrentTexture: vi.fn<() => { createView: ReturnType<typeof mockObj> }>(() => ({
            createView: mockObj(),
          })),
        } as unknown as GPUCanvasContext
      }
      return null
    } as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const cachedBlob = new Blob([new Uint8Array(2048)], { type: 'image/webp' })
    const initialRuntime = getSharedRcasRuntime()
    const initialUpscaler = getSharedTileUpscaler()
    vi.spyOn(initialUpscaler, 'upscale').mockImplementationOnce(async (req) => {
      req.onEncodedCache?.(cachedBlob)
      return {
        ok: true,
        bitmap: { width: 1416, height: 2000, close: mockVoid() } as unknown as ImageBitmap,
        localUvRect: { sx: 0, sy: 0.1, sw: 0.5, sh: 0.4 },
        coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
        mode: 'full-page',
        tileCount: 15,
      }
    })

    const img = createReadyImage(708, 1000, '/api/library/jm/1/pages/9/file')
    const wrapper = mount(ZoomClarityCanvas, {
      props: {
        clarityLevel: 'ai',
        active: true,
        pageIndex: 1,
        settledViewport: makeViewport({
          viewportWidth: 800,
          viewportHeight: 1000,
          srcRect: { sx: 0, sy: 0.1, sw: 0.5, sh: 0.4 },
        }),
        sourceImage: img,
      },
    })

    try {
      await flushAsync()
      expect(wrapper.find('canvas').attributes('data-stage')).toBe('sr')
      expect(getSrResultCacheStats().entries).toBe(1)

      // Tab goes hidden -> global lifecycle hard-destroys runtime & upscaler, controller detaches cleanly
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
      await nextTick()

      expect(wrapper.find('canvas').attributes('data-stage')).toBe('none')
      expect((wrapper.vm as unknown as { frameCommitted: boolean }).frameCommitted).toBe(false)
      const freshRuntime = getSharedRcasRuntime()
      const freshUpscaler = getSharedTileUpscaler()
      expect(freshRuntime).not.toBe(initialRuntime)
      expect(freshUpscaler).not.toBe(initialUpscaler)
      const freshUpscaleSpy = vi.spyOn(freshUpscaler, 'upscale')

      // Tab returns visible -> controller rebinds fresh runtime and restores 'sr' straight from srResultCache
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
      await flushAsync()

      expect(freshUpscaleSpy).not.toHaveBeenCalled()
      expect(createBitmapSpy).toHaveBeenCalledExactlyOnceWith(cachedBlob)
      expect(wrapper.find('canvas').attributes('data-stage')).toBe('sr')
      expect(useZoomClarity().aiUpscaleStatus.value).toBe('ready')
    } finally {
      wrapper.unmount()
      if (origVisDesc) {
        Object.defineProperty(document, 'visibilityState', origVisDesc)
      } else {
        delete (document as { visibilityState?: unknown }).visibilityState
      }
    }
  })
})
