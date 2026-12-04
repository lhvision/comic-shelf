import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  isDrawElementSupported,
  isHtmlInCanvasSupported,
  isWebGL2DrawElementSupported,
  isWebGpuDrawElementSupported,
} from '@/utils/canvasProbe'

describe('canvasProbe (Chrome/Edge 157 HTML-in-Canvas alignment)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('detects formal <canvas content="drawable"> support via HTMLCanvasElement.prototype', () => {
    expect(isHtmlInCanvasSupported()).toBe(false)

    const hadContent = 'content' in HTMLCanvasElement.prototype
    const origDesc = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'content')
    try {
      Object.defineProperty(HTMLCanvasElement.prototype, 'content', {
        value: '',
        configurable: true,
      })
      expect(isHtmlInCanvasSupported()).toBe(true)
    } finally {
      if (hadContent && origDesc) {
        Object.defineProperty(HTMLCanvasElement.prototype, 'content', origDesc)
      } else {
        delete (HTMLCanvasElement.prototype as unknown as Record<string, unknown>).content
      }
    }

    expect(isHtmlInCanvasSupported()).toBe(false)
  })

  it('detects Canvas 2D drawElementImage capability correctly', () => {
    expect(isDrawElementSupported()).toBe(false)

    const win = window as unknown as { CanvasRenderingContext2D?: unknown }
    const origCtx = win.CanvasRenderingContext2D
    try {
      class MockCtx2D {
        drawElementImage() {}
      }
      win.CanvasRenderingContext2D = MockCtx2D
      expect(isDrawElementSupported()).toBe(true)
    } finally {
      win.CanvasRenderingContext2D = origCtx
    }
  })

  it('detects WebGL2 texElementSubImage2D capability correctly', () => {
    expect(isWebGL2DrawElementSupported()).toBe(false)

    const g = globalThis as unknown as { WebGL2RenderingContext?: unknown }
    const orig = g.WebGL2RenderingContext
    try {
      class MockWebGL2 {
        texElementSubImage2D() {}
      }
      g.WebGL2RenderingContext = MockWebGL2
      expect(isWebGL2DrawElementSupported()).toBe(true)
    } finally {
      g.WebGL2RenderingContext = orig
    }
  })

  it('detects WebGPU GPUQueue.drawElementImageToTexture capability correctly', () => {
    expect(isWebGpuDrawElementSupported()).toBe(false)

    const g = globalThis as unknown as { GPUQueue?: unknown }
    const orig = g.GPUQueue
    try {
      class MockGPUQueue {
        drawElementImageToTexture() {}
      }
      g.GPUQueue = MockGPUQueue
      expect(isWebGpuDrawElementSupported()).toBe(true)
    } finally {
      g.GPUQueue = orig
    }
  })
})
