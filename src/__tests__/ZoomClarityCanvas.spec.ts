import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import ZoomClarityCanvas from '@/components/reader/ZoomClarityCanvas.vue'
import {
  BACKING_SHRINK_HYSTERESIS_MS,
  FSR_RCAS_LIMIT,
  IOS_SAFE_MAX_CANVAS_PIXELS,
  MAX_CANVAS_DIMENSION,
  clampCanvasBackingSize,
  computeSourceUploadRegion,
  destroySharedRcasRuntime,
  evaluateRcasPixel,
  getRuntimeMaxCanvasPixels,
  getSharedRcasRuntime,
  resetCanvasBlankProbeMemo,
  type RgbSample,
} from '@/utils/rcasShaders'
import type { ZoomSettledViewport } from '@/composables/usePageZoom'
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
    destroySharedRcasRuntime()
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
    destroySharedRcasRuntime()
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
