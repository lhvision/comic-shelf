import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  FULL_PAGE_SR_COARSE_MAX_TILES,
  FULL_PAGE_SR_DESKTOP_MAX_OUT_AREA,
  FULL_PAGE_SR_DESKTOP_MAX_OUT_DIM,
  FULL_PAGE_SR_DESKTOP_MAX_TILES,
  FULL_PAGE_SR_MAX_OUT_AREA,
  FULL_PAGE_SR_MAX_OUT_DIM,
  SR_DEFAULT_MAX_TILES,
  SR_MOBILE_MAX_TILES,
  SR_OUTPUT_TILE_SIZE,
  SR_TILE_OVERLAP,
  SR_TILE_SIZE,
  accumulateTileOutput,
  extractTileToNchw,
  finalizeStitchedRgba,
  float16BitsToFloat32,
  float32ToFloat16Bits,
  isCropGrayscale,
  isSrcRectCovered,
  mapSubRectToCoverage,
  planSrSourceCrop,
  planTileGrid,
  shouldSkipSrForHighRes,
} from '@/utils/tileSrMath'
import {
  IDLE_WORKER_TERMINATE_MS,
  createTileUpscaler,
  resetWebGpuF16SupportCache,
  supportsWebGpuF16,
} from '@/composables/useTileUpscaler'
import type { TileSrWorkerRequest, TileSrWorkerResponse } from '@/workers/tileSrWorker'

function makeReadyImage(width = 800, height = 1200): HTMLImageElement {
  const img = document.createElement('img')
  Object.defineProperty(img, 'complete', { value: true, configurable: true })
  Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true })
  Object.defineProperty(img, 'naturalHeight', { value: height, configurable: true })
  return img
}

function makeFakeBitmap(width = 320, height = 400) {
  const close = vi.fn<() => void>()
  return {
    width,
    height,
    close,
  } as unknown as ImageBitmap & { close: ReturnType<typeof vi.fn<() => void>> }
}

class FakeWorker {
  onmessage: ((event: MessageEvent<TileSrWorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  onmessageerror: ((event: MessageEvent) => void) | null = null
  readonly posted: Array<{ msg: TileSrWorkerRequest; transfer?: Transferable[] }> = []
  readonly terminate = vi.fn<() => void>()

  postMessage = vi.fn<(msg: TileSrWorkerRequest, transfer?: Transferable[]) => void>(
    (msg, transfer) => {
      this.posted.push({ msg, transfer })
    },
  )

  emitMessage(data: TileSrWorkerResponse) {
    this.onmessage?.({ data } as MessageEvent<TileSrWorkerResponse>)
  }

  emitError(message: string) {
    this.onerror?.({ message } as ErrorEvent)
  }

  emitMessageError() {
    this.onmessageerror?.({} as MessageEvent)
  }
}

describe('tileSrMath pure geometry & tensor pipeline', () => {
  it('snaps fractional viewport-crop bounds outward to integer pixels and preserves exact sub-pixel UV alignment via mapSubRectToCoverage', () => {
    // 800 x 12000 tall webtoon with fractional visible rect [123.4, 2000.6] -> [443.7, 2480.2]
    const activeRect = {
      sx: 123.4 / 800,
      sy: 2000.6 / 12000,
      sw: (443.7 - 123.4) / 800,
      sh: (2480.2 - 2000.6) / 12000,
    }
    const plan = planSrSourceCrop(800, 12000, activeRect, {
      maxTextureDimension2D: 8192,
      isCoarsePointer: false,
    })
    expect(plan.mode).toBe('viewport-crop')
    expect(Number.isInteger(plan.cropX)).toBe(true)
    expect(Number.isInteger(plan.cropY)).toBe(true)
    expect(Number.isInteger(plan.cropW)).toBe(true)
    expect(Number.isInteger(plan.cropH)).toBe(true)
    expect(isSrcRectCovered(activeRect, plan.coverageNorm)).toBe(true)

    const localUv = mapSubRectToCoverage(activeRect, plan.coverageNorm)
    // Sub-pixel localUvRect reconstructs the exact original fractional source coordinates
    expect(plan.cropX + localUv.sx * plan.cropW).toBeCloseTo(123.4, 4)
    expect(plan.cropY + localUv.sy * plan.cropH).toBeCloseTo(2000.6, 4)
    expect(localUv.sw * plan.cropW).toBeCloseTo(443.7 - 123.4, 4)
    expect(localUv.sh * plan.cropH).toBeCloseTo(2480.2 - 2000.6, 4)
  })

  it('short-circuits native high-res crops at >= 95% of physical canvas target', () => {
    expect(shouldSkipSrForHighRes(960, 760, 1000, 800)).toBe(true)
    expect(shouldSkipSrForHighRes(1200, 1000, 1000, 800)).toBe(true)
    expect(shouldSkipSrForHighRes(400, 500, 1000, 800)).toBe(false)
    expect(shouldSkipSrForHighRes(960, 500, 1000, 800)).toBe(false)
  })

  it('plans 1..4 static 256x256 tiles cleanly with symmetric overlap and respects maxTiles budget', () => {
    // 1 tile (small crop <= 256)
    const p1 = planTileGrid(200, 180)
    expect(p1.tooLarge).toBe(false)
    expect(p1.cols).toBe(1)
    expect(p1.rows).toBe(1)
    expect(p1.tiles).toHaveLength(1)
    expect(p1.tiles[0]).toMatchObject({ x: 0, y: 0, validW: 200, validH: 180 })

    // 2x2 grid covering 488x488 exactly (256 + 232)
    const p4 = planTileGrid(488, 488)
    expect(p4.tooLarge).toBe(false)
    expect(p4.cols).toBe(2)
    expect(p4.rows).toBe(2)
    expect(p4.tiles).toHaveLength(4)
    expect(p4.tiles[0]).toMatchObject({
      x: 0,
      y: 0,
      hasLeftNeighbor: false,
      hasRightNeighbor: true,
      hasTopNeighbor: false,
      hasBottomNeighbor: true,
    })
    expect(p4.tiles[3]).toMatchObject({
      x: 232,
      y: 232,
      hasLeftNeighbor: true,
      hasRightNeighbor: false,
      hasTopNeighbor: true,
      hasBottomNeighbor: false,
    })

    // Desktop 800x540 crop fits within default 12-tile sequential budget at full resolution
    const pDesktop = planTileGrid(800, 540)
    expect(pDesktop.tooLarge).toBe(false)
    expect(pDesktop.procW).toBe(800)
    expect(pDesktop.procH).toBe(540)
    expect(pDesktop.tiles.length).toBeLessThanOrEqual(12)

    // Huge crop exceeding maxTiles even at 0.75x pre-scale must skip instead of downscaling blurry
    const pTooLarge = planTileGrid(2000, 2000, { maxTiles: 4 })
    expect(pTooLarge.tooLarge).toBe(true)
    expect(pTooLarge.tiles).toHaveLength(0)
  })

  it('round-trips IEEE-754 float16 bit encoding accurately across normals and subnormals', () => {
    const samples = [0, 0.0625, 0.25, 0.5, 0.75, 1]
    for (const val of samples) {
      const bits = float32ToFloat16Bits(val)
      expect(float16BitsToFloat32(bits)).toBeCloseTo(val, 3)
    }
    expect(Number.isNaN(float16BitsToFloat32(0x7e00))).toBe(true)

    // Subnormal IEEE-754 round-to-nearest-even boundary parity
    expect(float32ToFloat16Bits(2 ** -25 * 1.5)).toBe(0x0001)
    expect(float32ToFloat16Bits(2 ** -25)).toBe(0x0000)
    expect(float32ToFloat16Bits(2 ** -24)).toBe(0x0001)
    expect(float32ToFloat16Bits(-(2 ** -25 * 1.5))).toBe(0x8001)
    expect(float32ToFloat16Bits(2 ** -26)).toBe(0x0000)
  })

  it('uses edge-replicate padding (no black border halo) and classifies B&W vs warm/sepia/color crops uniformly', () => {
    // 100x80 white B&W manga patch (pixel value 240,240,240)
    const bwRgba = new Uint8ClampedArray(100 * 80 * 4)
    for (let i = 0; i < 100 * 80; i++) {
      bwRgba[i * 4] = 240
      bwRgba[i * 4 + 1] = 240
      bwRgba[i * 4 + 2] = 240
      bwRgba[i * 4 + 3] = 255
    }
    expect(isCropGrayscale(bwRgba, 100, 80)).toBe(true)

    const tile = planTileGrid(100, 80).tiles[0]!
    const bwData = extractTileToNchw(bwRgba, 100, 80, tile, 'float32', SR_TILE_SIZE)
    // Out-of-bounds padded bottom-right corner must replicate 240/255 (~0.941), NOT 0.0 black
    const lastPix = SR_TILE_SIZE * SR_TILE_SIZE - 1
    expect(bwData[lastPix]).toBeCloseTo(240 / 255, 3)

    // B&W page with zero-mean +/-4 JPEG chroma noise stays grayscale
    const noisyBwRgba = bwRgba.slice()
    for (let i = 0; i < 100 * 80; i++) {
      const delta = i % 2 === 0 ? 3 : -3
      noisyBwRgba[i * 4] = 200 + delta
      noisyBwRgba[i * 4 + 1] = 200
      noisyBwRgba[i * 4 + 2] = 200 - delta
    }
    expect(isCropGrayscale(noisyBwRgba, 100, 80)).toBe(true)

    // Warm/sepia paper RGB(246, 240, 234) (|r-b|=12) MUST NOT be desaturated
    const sepiaRgba = new Uint8ClampedArray(100 * 80 * 4)
    for (let i = 0; i < 100 * 80; i++) {
      sepiaRgba[i * 4] = 246
      sepiaRgba[i * 4 + 1] = 240
      sepiaRgba[i * 4 + 2] = 234
      sepiaRgba[i * 4 + 3] = 255
    }
    expect(isCropGrayscale(sepiaRgba, 100, 80)).toBe(false)

    // Subtle uniform warm tint RGB(246, 243, 240) (spread=6, mean bias=6 > 1.5) MUST NOT be desaturated
    const subtleWarmRgba = new Uint8ClampedArray(100 * 80 * 4)
    for (let i = 0; i < 100 * 80; i++) {
      subtleWarmRgba[i * 4] = 246
      subtleWarmRgba[i * 4 + 1] = 243
      subtleWarmRgba[i * 4 + 2] = 240
      subtleWarmRgba[i * 4 + 3] = 255
    }
    expect(isCropGrayscale(subtleWarmRgba, 100, 80)).toBe(false)

    // Mostly white crop with a small color accent classifies entire crop as color (no per-tile seam)
    const colorRgba = bwRgba.slice()
    colorRgba[0] = 240
    colorRgba[1] = 40
    colorRgba[2] = 40
    expect(isCropGrayscale(colorRgba, 100, 80)).toBe(false)
  })

  it('blends overlapping tiles seamlessly via C1 cosine feathering, neutralizes B&W chroma drift, and rejects NaN', () => {
    const plan = planTileGrid(360, 200)
    expect(plan.cols).toBe(2)
    expect(plan.rows).toBe(1)

    const accRgb = new Float32Array(plan.outW * plan.outH * 3)
    const accWeight = new Float32Array(plan.outW * plan.outH)
    const planeSize = SR_OUTPUT_TILE_SIZE * SR_OUTPUT_TILE_SIZE

    // Two overlapping tiles with slight simulated anime chroma tint on a B&W page
    const tileOut = new Float32Array(planeSize * 3)
    for (let i = 0; i < planeSize; i++) {
      tileOut[i] = 0.82
      tileOut[planeSize + i] = 0.8
      tileOut[planeSize * 2 + i] = 0.78
    }

    for (const tile of plan.tiles) {
      const ok = accumulateTileOutput(tileOut, tile, plan.outW, plan.outH, accRgb, accWeight, {
        overlap: SR_TILE_OVERLAP,
        outputTileSize: SR_OUTPUT_TILE_SIZE,
        forceGrayscale: true,
      })
      expect(ok).toBe(true)
    }

    const rgba = finalizeStitchedRgba(accRgb, accWeight, plan.outW, plan.outH)
    // Every pixel across the seam and interior must be completely uniform and pure neutral gray (R===G===B)
    const expectedLuma = Math.round((0.299 * 0.82 + 0.587 * 0.8 + 0.114 * 0.78) * 255)
    for (let x = 0; x < plan.outW; x += 17) {
      const idx = (100 * plan.outW + x) * 4
      expect(rgba[idx]).toBe(expectedLuma)
      expect(rgba[idx + 1]).toBe(expectedLuma)
      expect(rgba[idx + 2]).toBe(expectedLuma)
      expect(rgba[idx + 3]).toBe(255)
    }

    // Raw Uint16Array IEEE-754 float16 fallback decoding works identically
    const halfOne = float32ToFloat16Bits(0.5)
    const u16Out = new Uint16Array(planeSize * 3).fill(halfOne)
    const accRgb2 = new Float32Array(plan.outW * plan.outH * 3)
    const accW2 = new Float32Array(plan.outW * plan.outH)
    expect(
      accumulateTileOutput(u16Out, plan.tiles[0]!, plan.outW, plan.outH, accRgb2, accW2, {
        isRawUint16Float16: true,
      }),
    ).toBe(true)
    const rgba2 = finalizeStitchedRgba(accRgb2, accW2, plan.outW, plan.outH)
    expect(rgba2[0]).toBe(128)

    // NaN detection aborts cleanly
    const nanOut = new Float32Array(planeSize * 3)
    nanOut[42] = Number.NaN
    expect(accumulateTileOutput(nanOut, plan.tiles[0]!, plan.outW, plan.outH, accRgb2, accW2)).toBe(
      false,
    )
  })

  it('plans full-page SR for normal comic pages and overscanned viewport-crop for tall webtoons or oversized scans', () => {
    expect(FULL_PAGE_SR_MAX_OUT_DIM).toBe(4096)
    expect(FULL_PAGE_SR_MAX_OUT_AREA).toBe(10_000_000)
    expect(FULL_PAGE_SR_DESKTOP_MAX_OUT_DIM).toBe(4608)
    expect(FULL_PAGE_SR_DESKTOP_MAX_OUT_AREA).toBe(14_000_000)
    expect(FULL_PAGE_SR_DESKTOP_MAX_TILES).toBe(72)
    expect(FULL_PAGE_SR_COARSE_MAX_TILES).toBe(16)

    // Normal low-res comic page (708x1000, 3x5=15 tiles): eligible for full-page on BOTH desktop and coarse mobile
    const desktopLowRes = planSrSourceCrop(
      708,
      1000,
      { sx: 0.1, sy: 0.2, sw: 0.4, sh: 0.4 },
      { maxTextureDimension2D: 8192, isCoarsePointer: false },
    )
    expect(desktopLowRes).toEqual({
      mode: 'full-page',
      cropX: 0,
      cropY: 0,
      cropW: 708,
      cropH: 1000,
      coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
      maxTiles: FULL_PAGE_SR_DESKTOP_MAX_TILES,
    })

    const mobileLowRes = planSrSourceCrop(
      708,
      1000,
      { sx: 0.1, sy: 0.2, sw: 0.4, sh: 0.4 },
      { maxTextureDimension2D: 8192, isCoarsePointer: true },
    )
    expect(mobileLowRes.mode).toBe('full-page')
    expect(mobileLowRes.maxTiles).toBe(FULL_PAGE_SR_COARSE_MAX_TILES)

    // Standard 800x1200 page (4x6=24 tiles): full-page on desktop, overscanned viewport-crop on coarse mobile (>16)
    const desktopStd = planSrSourceCrop(
      800,
      1200,
      { sx: 0.2, sy: 0.2, sw: 0.4, sh: 0.3 },
      { maxTextureDimension2D: 8192, isCoarsePointer: false },
    )
    expect(desktopStd.mode).toBe('full-page')
    expect(desktopStd.cropW).toBe(800)
    expect(desktopStd.cropH).toBe(1200)

    const mobileStd = planSrSourceCrop(
      800,
      1200,
      { sx: 0.2, sy: 0.2, sw: 0.4, sh: 0.3 },
      { maxTextureDimension2D: 8192, isCoarsePointer: true },
    )
    expect(mobileStd.mode).toBe('viewport-crop')
    expect(mobileStd.maxTiles).toBe(SR_MOBILE_MAX_TILES)
    expect(isSrcRectCovered({ sx: 0.2, sy: 0.2, sw: 0.4, sh: 0.3 }, mobileStd.coverageNorm)).toBe(
      true,
    )

    // Real-library desktop pages: 1280x1814 (48 tiles), 1351x1920 (54 tiles), 1500x2133 (70 tiles @ 8192 GPU)
    const desktopCases = [
      { w: 1280, h: 1814, expectedTiles: 48 },
      { w: 1351, h: 1920, expectedTiles: 54 },
      { w: 1500, h: 2133, expectedTiles: 70 },
    ] as const
    for (const { w, h, expectedTiles } of desktopCases) {
      const plan = planSrSourceCrop(
        w,
        h,
        { sx: 0.15, sy: 0.2, sw: 0.4, sh: 0.35 },
        { maxTextureDimension2D: 8192, isCoarsePointer: false },
      )
      expect(plan).toEqual({
        mode: 'full-page',
        cropX: 0,
        cropY: 0,
        cropW: w,
        cropH: h,
        coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
        maxTiles: FULL_PAGE_SR_DESKTOP_MAX_TILES,
      })
      const grid = planTileGrid(plan.cropW, plan.cropH, { maxTiles: plan.maxTiles })
      expect(grid.tooLarge).toBe(false)
      expect(grid.procW).toBe(w)
      expect(grid.procH).toBe(h)
      expect(grid.tiles).toHaveLength(expectedTiles)

      // Coarse mobile pointer keeps conservative 4096 / 10 MP / 16-tile protection
      const mobileFallback = planSrSourceCrop(
        w,
        h,
        { sx: 0.15, sy: 0.2, sw: 0.4, sh: 0.35 },
        { maxTextureDimension2D: 8192, isCoarsePointer: true },
      )
      expect(mobileFallback.mode).toBe('viewport-crop')
      expect(mobileFallback.maxTiles).toBe(SR_MOBILE_MAX_TILES)
    }

    // 1500x2133 (2x height = 4266 > 4096) safely falls back to viewport-crop on 4096-capped GPUs
    const desktop4096Fallback = planSrSourceCrop(
      1500,
      2133,
      { sx: 0.15, sy: 0.2, sw: 0.4, sh: 0.35 },
      { maxTextureDimension2D: 4096, isCoarsePointer: false },
    )
    expect(desktop4096Fallback.mode).toBe('viewport-crop')
    expect(desktop4096Fallback.maxTiles).toBe(SR_DEFAULT_MAX_TILES)
    expect(desktop4096Fallback.cropW * 2).toBeLessThanOrEqual(FULL_PAGE_SR_MAX_OUT_DIM)
    expect(desktop4096Fallback.cropH * 2).toBeLessThanOrEqual(FULL_PAGE_SR_MAX_OUT_DIM)

    // Coarse mobile also enforces 4096 edge limit even when tile count (9 <= 16) and area (< 10 MP) pass
    const mobileEdgeCapped = planSrSourceCrop(
      2060,
      200,
      { sx: 0.1, sy: 0, sw: 0.3, sh: 1 },
      { maxTextureDimension2D: 8192, isCoarsePointer: true },
    )
    expect(mobileEdgeCapped.mode).toBe('viewport-crop')
    expect(mobileEdgeCapped.maxTiles).toBe(SR_MOBILE_MAX_TILES)

    // Desktop area cap (14 MP) still protects oversized scans (2000x1800 -> 14.4 MP, 72 tiles, <= 4608 edge)
    const desktopAreaCapped = planSrSourceCrop(
      2000,
      1800,
      { sx: 0.1, sy: 0.1, sw: 0.3, sh: 0.3 },
      { maxTextureDimension2D: 8192, isCoarsePointer: false },
    )
    expect(desktopAreaCapped.mode).toBe('viewport-crop')
    expect(desktopAreaCapped.maxTiles).toBe(SR_DEFAULT_MAX_TILES)

    // Tall webtoons (800x8000 and 800x12000): exceed desktop dim/area -> overscanned viewport-crop (~15% margin)
    const tallStripRect = { sx: 0.15, sy: 0.35, sw: 0.5, sh: 0.06 } // 400x480px visible
    const tallStrip = planSrSourceCrop(800, 8000, tallStripRect, {
      maxTextureDimension2D: 8192,
      isCoarsePointer: false,
    })
    expect(tallStrip.mode).toBe('viewport-crop')
    expect(tallStrip.maxTiles).toBe(SR_DEFAULT_MAX_TILES)
    expect(isSrcRectCovered(tallStripRect, tallStrip.coverageNorm)).toBe(true)
    expect(tallStrip.cropH * 2).toBeLessThanOrEqual(FULL_PAGE_SR_MAX_OUT_DIM)

    const activeRect = { sx: 0.2, sy: 0.3, sw: 0.5, sh: 0.04 } // 400x480px visible
    const webtoon = planSrSourceCrop(800, 12000, activeRect, {
      maxTextureDimension2D: 8192,
      isCoarsePointer: false,
    })
    expect(webtoon.mode).toBe('viewport-crop')
    expect(webtoon.maxTiles).toBe(SR_DEFAULT_MAX_TILES)
    // Overscan expanded beyond visible 400x480 while staying within viewport tile budget
    expect(webtoon.cropW).toBeGreaterThan(400)
    expect(webtoon.cropH).toBeGreaterThan(480)
    expect(isSrcRectCovered(activeRect, webtoon.coverageNorm)).toBe(true)
    const webtoonGrid = planTileGrid(webtoon.cropW, webtoon.cropH, { maxTiles: webtoon.maxTiles })
    expect(webtoonGrid.tooLarge).toBe(false)
    expect(webtoonGrid.tiles.length).toBeLessThanOrEqual(SR_DEFAULT_MAX_TILES)

    // Constrained GPU maxTextureDimension2D=2048 forces viewport-crop on 1200x1200 (2400 > 2048)
    const constrained = planSrSourceCrop(
      1200,
      1200,
      { sx: 0.1, sy: 0.1, sw: 0.3, sh: 0.3 },
      { maxTextureDimension2D: 2048 },
    )
    expect(constrained.mode).toBe('viewport-crop')
    expect(constrained.cropW * 2).toBeLessThanOrEqual(2048)
    expect(constrained.cropH * 2).toBeLessThanOrEqual(2048)
  })

  it('accurately checks rect coverage and computes exact sub-pixel localUvRect via mapSubRectToCoverage', () => {
    const full = { sx: 0, sy: 0, sw: 1, sh: 1 }
    const sub = { sx: 0.15, sy: 0.25, sw: 0.4, sh: 0.35 }
    expect(isSrcRectCovered(sub, full)).toBe(true)
    expect(mapSubRectToCoverage(sub, full)).toEqual(sub)

    const overscan = { sx: 0.1, sy: 0.2, sw: 0.6, sh: 0.4 }
    const inside = { sx: 0.25, sy: 0.3, sw: 0.3, sh: 0.2 }
    expect(isSrcRectCovered(inside, overscan)).toBe(true)
    const mapped = mapSubRectToCoverage(inside, overscan)
    expect(mapped.sx).toBeCloseTo(0.25, 6)
    expect(mapped.sy).toBeCloseTo(0.25, 6)
    expect(mapped.sw).toBeCloseTo(0.5, 6)
    expect(mapped.sh).toBeCloseTo(0.5, 6)
    // Round-trip reconstruction matches original normalized source rect exactly
    expect(overscan.sx + mapped.sx * overscan.sw).toBeCloseTo(inside.sx, 6)
    expect(overscan.sy + mapped.sy * overscan.sh).toBeCloseTo(inside.sy, 6)
    expect(mapped.sw * overscan.sw).toBeCloseTo(inside.sw, 6)
    expect(mapped.sh * overscan.sh).toBeCloseTo(inside.sh, 6)

    // Rect extending outside coverage is rejected
    expect(isSrcRectCovered({ sx: 0.05, sy: 0.25, sw: 0.3, sh: 0.2 }, overscan)).toBe(false)
    expect(isSrcRectCovered({ sx: 0.45, sy: 0.25, sw: 0.3, sh: 0.2 }, overscan)).toBe(false)
  })
})

describe('useTileUpscaler lifecycle & preemption', () => {
  const origGpu = (navigator as Navigator & { gpu?: unknown }).gpu
  const origWorker = globalThis.Worker
  const origOffscreen = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas
  const origCreateImageBitmap = globalThis.createImageBitmap

  function installWebGpuEnv(hasF16: boolean) {
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<{ features: Set<string> }>>(async () => ({
          features: new Set(hasF16 ? ['shader-f16'] : []),
        })),
      },
      configurable: true,
    })
    ;(globalThis as { Worker?: unknown }).Worker = FakeWorker
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {}
    globalThis.createImageBitmap = vi.fn<
      (
        src: ImageBitmapSource,
        x?: number,
        y?: number,
        w?: number,
        h?: number,
      ) => Promise<ImageBitmap>
    >(async (_src, _x, _y, w, h) =>
      makeFakeBitmap(w ?? 320, h ?? 400),
    ) as unknown as typeof createImageBitmap
  }

  beforeEach(() => {
    resetWebGpuF16SupportCache()
  })

  afterEach(() => {
    resetWebGpuF16SupportCache()
    Object.defineProperty(navigator, 'gpu', { value: origGpu, configurable: true })
    ;(globalThis as { Worker?: unknown }).Worker = origWorker
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = origOffscreen
    globalThis.createImageBitmap = origCreateImageBitmap
    vi.restoreAllMocks()
  })

  it('strictly gates on shader-f16 and never spawns Worker on unsupported hardware', async () => {
    installWebGpuEnv(false)
    expect(await supportsWebGpuF16()).toBe(false)

    const workerFactory = vi.fn<() => Worker>(() => new FakeWorker() as unknown as Worker)
    const upscaler = createTileUpscaler(workerFactory)
    const res = await upscaler.upscale({
      image: makeReadyImage(800, 1200),
      uvRect: { sx: 0.1, sy: 0.1, sw: 0.4, sh: 0.4 },
      targetWidth: 1200,
      targetHeight: 1600,
    })

    expect(res).toEqual({ ok: false, reason: 'webgpu-f16-unsupported' })
    expect(workerFactory).not.toHaveBeenCalled()
    upscaler.destroy()
  })

  it('short-circuits native high-resolution crops without spawning Worker', async () => {
    installWebGpuEnv(true)
    const workerFactory = vi.fn<() => Worker>(() => new FakeWorker() as unknown as Worker)
    const upscaler = createTileUpscaler(workerFactory)

    const res = await upscaler.upscale({
      image: makeReadyImage(2400, 3600),
      uvRect: { sx: 0, sy: 0, sw: 0.5, sh: 0.5 }, // 1200x1800 crop vs 1000x1200 canvas
      targetWidth: 1000,
      targetHeight: 1200,
    })

    expect(res).toEqual({ ok: false, skipped: true, reason: 'native-res-sufficient' })
    expect(workerFactory).not.toHaveBeenCalled()
    upscaler.destroy()
  })

  it('executes full upscale flow, forwards status, preempts superseded jobs, and closes late stale bitmaps', async () => {
    installWebGpuEnv(true)
    const workers: FakeWorker[] = []
    const upscaler = createTileUpscaler(() => {
      const w = new FakeWorker()
      workers.push(w)
      return w as unknown as Worker
    })

    const statuses: string[] = []
    const img = makeReadyImage(800, 1200)

    const job1Promise = upscaler.upscale({
      image: img,
      uvRect: { sx: 0.1, sy: 0.1, sw: 0.4, sh: 0.3 },
      targetWidth: 1000,
      targetHeight: 1000,
      onStatus: (s) => statuses.push(s),
    })

    await vi.waitFor(() => {
      expect(workers).toHaveLength(1)
      expect(workers[0]!.posted).toHaveLength(1)
    })

    const w = workers[0]!
    const firstMsg = w.posted[0]!.msg
    expect(firstMsg.type).toBe('upscale')
    const job1Id = firstMsg.type === 'upscale' ? firstMsg.jobId : -1

    w.emitMessage({ type: 'status', jobId: job1Id, status: 'downloading' })
    w.emitMessage({ type: 'status', jobId: job1Id, status: 'processing' })
    expect(statuses).toEqual(['downloading', 'processing'])

    // Supersede job1 with job2
    const job2Promise = upscaler.upscale({
      image: img,
      uvRect: { sx: 0.3, sy: 0.2, sw: 0.4, sh: 0.3 },
      targetWidth: 1000,
      targetHeight: 1000,
    })

    const job1Result = await job1Promise
    expect(job1Result).toEqual({ ok: false, skipped: true, reason: 'superseded' })
    expect(w.posted.some((p) => p.msg.type === 'cancel' && p.msg.jobId === job1Id)).toBe(true)

    // Late stale bitmap from job1 MUST be closed immediately without leaking
    const staleBitmap = makeFakeBitmap(640, 720)
    w.emitMessage({ type: 'result', jobId: job1Id, bitmap: staleBitmap, tileCount: 2 })
    expect(staleBitmap.close).toHaveBeenCalledTimes(1)

    await vi.waitFor(() => {
      expect(w.posted.filter((p) => p.msg.type === 'upscale')).toHaveLength(2)
    })
    const secondUpscale = w.posted.filter((p) => p.msg.type === 'upscale')[1]!.msg
    const job2Id = secondUpscale.type === 'upscale' ? secondUpscale.jobId : -1

    const goodBitmap = makeFakeBitmap(640, 720)
    w.emitMessage({ type: 'result', jobId: job2Id, bitmap: goodBitmap, tileCount: 2 })

    const job2Result = await job2Promise
    expect(job2Result.ok).toBe(true)
    expect(job2Result.ok ? job2Result.bitmap : null).toBe(goodBitmap)
    expect(job2Result.ok ? job2Result.tileCount : 0).toBe(2)

    upscaler.releaseSession()
    expect(w.posted.at(-1)?.msg).toEqual({ type: 'release' })
    upscaler.destroy()
    expect(w.terminate).toHaveBeenCalledTimes(1)
  })

  it('cancels on AbortSignal and terminates + respawns fresh Worker after device-lost', async () => {
    installWebGpuEnv(true)
    const workers: FakeWorker[] = []
    const upscaler = createTileUpscaler(() => {
      const w = new FakeWorker()
      workers.push(w)
      return w as unknown as Worker
    })

    const img = makeReadyImage(800, 1200)
    const ac = new AbortController()

    const abortedPromise = upscaler.upscale({
      image: img,
      uvRect: { sx: 0, sy: 0, sw: 0.4, sh: 0.3 },
      targetWidth: 1000,
      targetHeight: 1000,
      signal: ac.signal,
    })

    await vi.waitFor(() => {
      expect(workers).toHaveLength(1)
      expect(workers[0]!.posted).toHaveLength(1)
    })

    ac.abort()
    expect(await abortedPromise).toEqual({ ok: false, skipped: true, reason: 'aborted' })

    // Trigger device-lost during an active job -> Worker must be terminated
    const lostJobPromise = upscaler.upscale({
      image: img,
      uvRect: { sx: 0, sy: 0, sw: 0.4, sh: 0.3 },
      targetWidth: 1000,
      targetHeight: 1000,
    })
    await vi.waitFor(() => {
      expect(workers[0]!.posted.filter((p) => p.msg.type === 'upscale')).toHaveLength(2)
    })

    workers[0]!.emitMessage({ type: 'device-lost', reason: 'webgpu-device-lost:destroyed' })
    expect(await lostJobPromise).toEqual({ ok: false, reason: 'webgpu-device-lost:destroyed' })
    expect(workers[0]!.terminate).toHaveBeenCalledTimes(1)

    // Subsequent upscale lazily spawns a fresh Worker (#2)
    const recoveryPromise = upscaler.upscale({
      image: img,
      uvRect: { sx: 0, sy: 0, sw: 0.4, sh: 0.3 },
      targetWidth: 1000,
      targetHeight: 1000,
    })
    await vi.waitFor(() => {
      expect(workers).toHaveLength(2)
      expect(workers[1]!.posted).toHaveLength(1)
    })
    const recMsg = workers[1]!.posted[0]!.msg
    const recId = recMsg.type === 'upscale' ? recMsg.jobId : -1
    const recBitmap = makeFakeBitmap(640, 720)
    workers[1]!.emitMessage({ type: 'result', jobId: recId, bitmap: recBitmap, tileCount: 2 })
    expect((await recoveryPromise).ok).toBe(true)

    upscaler.destroy()
  })

  it('prevents zombie Worker spawn when destroy() or cancelActive() runs while createImageBitmap() is pending', async () => {
    installWebGpuEnv(true)
    const lateBitmap = makeFakeBitmap(320, 400)
    let resolveCrop!: (bmp: ImageBitmap) => void
    globalThis.createImageBitmap = vi.fn<() => Promise<ImageBitmap>>(
      () =>
        new Promise<ImageBitmap>((resolve) => {
          resolveCrop = resolve
        }),
    ) as unknown as typeof createImageBitmap

    const workerFactory = vi.fn<() => Worker>(() => new FakeWorker() as unknown as Worker)
    const upscaler = createTileUpscaler(workerFactory)

    // Start upscale without AbortSignal; pause inside createImageBitmap()
    const pendingPromise = upscaler.upscale({
      image: makeReadyImage(800, 1200),
      uvRect: { sx: 0, sy: 0, sw: 0.4, sh: 0.3 },
      targetWidth: 1000,
      targetHeight: 1000,
    })

    await vi.waitFor(() => {
      expect(globalThis.createImageBitmap).toHaveBeenCalledTimes(1)
    })

    // destroy() (which calls cancelActive()) runs BEFORE createImageBitmap resolves
    upscaler.destroy()
    resolveCrop(lateBitmap)

    expect(await pendingPromise).toEqual({ ok: false, skipped: true, reason: 'cancelled' })
    expect(lateBitmap.close).toHaveBeenCalledTimes(1)
    expect(workerFactory).not.toHaveBeenCalled()
  })

  it('recovers from worker.onmessageerror and terminates wedged Worker on watchdog timeout (extended by status heartbeats)', async () => {
    installWebGpuEnv(true)
    vi.useFakeTimers()
    try {
      const workers: FakeWorker[] = []
      const upscaler = createTileUpscaler(
        () => {
          const w = new FakeWorker()
          workers.push(w)
          return w as unknown as Worker
        },
        { jobTimeoutMs: 500 },
      )

      const img = makeReadyImage(800, 1200)

      // 1. onmessageerror must terminate Worker and settle activeJob cleanly
      const msgErrPromise = upscaler.upscale({
        image: img,
        uvRect: { sx: 0, sy: 0, sw: 0.4, sh: 0.3 },
        targetWidth: 1000,
        targetHeight: 1000,
      })
      await vi.waitFor(() => {
        expect(workers).toHaveLength(1)
        expect(workers[0]!.posted).toHaveLength(1)
      })
      workers[0]!.emitMessageError()
      expect(await msgErrPromise).toEqual({ ok: false, reason: 'worker-message-error' })
      expect(workers[0]!.terminate).toHaveBeenCalledTimes(1)

      // 2. Watchdog timeout is extended by status heartbeats, then terminates wedged Worker on silence
      const statuses: string[] = []
      const hangPromise = upscaler.upscale({
        image: img,
        uvRect: { sx: 0, sy: 0, sw: 0.4, sh: 0.3 },
        targetWidth: 1000,
        targetHeight: 1000,
        onStatus: (s) => statuses.push(s),
      })
      await vi.waitFor(() => {
        expect(workers).toHaveLength(2)
        expect(workers[1]!.posted).toHaveLength(1)
      })
      const jobMsg = workers[1]!.posted[0]!.msg
      const hangJobId = jobMsg.type === 'upscale' ? jobMsg.jobId : -1

      // Advance 400ms (< 500ms) and send a status heartbeat -> watchdog resets for another 500ms
      vi.advanceTimersByTime(400)
      workers[1]!.emitMessage({ type: 'status', jobId: hangJobId, status: 'processing' })
      expect(statuses).toEqual(['processing'])
      vi.advanceTimersByTime(400)
      expect(workers[1]!.terminate).not.toHaveBeenCalled()

      // Advance past the reset deadline -> Worker terminated and job resolves with worker-timeout
      vi.advanceTimersByTime(150)
      expect(await hangPromise).toEqual({ ok: false, reason: 'worker-timeout' })
      expect(workers[1]!.terminate).toHaveBeenCalledTimes(1)

      upscaler.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('dispatches full-page crop with desktop 72-tile budget on low-res pages and overscanned viewport-crop on tall webtoons', async () => {
    installWebGpuEnv(true)
    const workers: FakeWorker[] = []
    const upscaler = createTileUpscaler(() => {
      const w = new FakeWorker()
      workers.push(w)
      return w as unknown as Worker
    })

    // 1. Low-res 708x1000 comic page zoomed to 40%x40% on 1000x1200 canvas -> runs full-page SR (NOT HD-skipped)
    const lowResImg = makeReadyImage(708, 1000)
    const fullPromise = upscaler.upscale({
      image: lowResImg,
      uvRect: { sx: 0.1, sy: 0.2, sw: 0.4, sh: 0.4 },
      targetWidth: 1000,
      targetHeight: 1200,
    })

    await vi.waitFor(() => {
      expect(workers).toHaveLength(1)
      expect(workers[0]!.posted).toHaveLength(1)
    })
    expect(globalThis.createImageBitmap).toHaveBeenCalledWith(lowResImg, 0, 0, 708, 1000)
    const fullMsg = workers[0]!.posted[0]!.msg
    expect(fullMsg).toMatchObject({ type: 'upscale', maxTiles: FULL_PAGE_SR_DESKTOP_MAX_TILES })
    const fullJobId = fullMsg.type === 'upscale' ? fullMsg.jobId : -1
    workers[0]!.emitMessage({
      type: 'result',
      jobId: fullJobId,
      bitmap: makeFakeBitmap(1416, 2000),
      tileCount: 15,
    })

    const fullRes = await fullPromise
    expect(fullRes).toMatchObject({
      ok: true,
      mode: 'full-page',
      coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
      localUvRect: { sx: 0.1, sy: 0.2, sw: 0.4, sh: 0.4 },
    })

    // 2. Tall webtoon 800x12000 -> overscanned viewport-crop with 12-tile budget
    const webtoonImg = makeReadyImage(800, 12000)
    const wtPromise = upscaler.upscale({
      image: webtoonImg,
      uvRect: { sx: 0.2, sy: 0.3, sw: 0.5, sh: 0.04 },
      targetWidth: 1000,
      targetHeight: 1200,
    })

    await vi.waitFor(() => {
      expect(workers[0]!.posted.filter((p) => p.msg.type === 'upscale')).toHaveLength(2)
    })
    const wtMsg = workers[0]!.posted.filter((p) => p.msg.type === 'upscale')[1]!.msg
    expect(wtMsg).toMatchObject({ type: 'upscale', maxTiles: SR_DEFAULT_MAX_TILES })
    const wtJobId = wtMsg.type === 'upscale' ? wtMsg.jobId : -1
    workers[0]!.emitMessage({
      type: 'result',
      jobId: wtJobId,
      bitmap: makeFakeBitmap(1040, 1248),
      tileCount: 6,
    })

    const wtRes = await wtPromise
    expect(wtRes).toMatchObject({ ok: true, mode: 'viewport-crop' })
    const wtCoverage = wtRes.ok ? wtRes.coverageNorm : { sx: 0, sy: 0, sw: 0, sh: 0 }
    expect(isSrcRectCovered({ sx: 0.2, sy: 0.3, sw: 0.5, sh: 0.04 }, wtCoverage)).toBe(true)

    upscaler.destroy()
  })

  it('auto-terminates idle Worker 30s after releaseSession and cancels the timer when a new upscale starts', async () => {
    installWebGpuEnv(true)
    vi.useFakeTimers()
    try {
      expect(IDLE_WORKER_TERMINATE_MS).toBe(30_000)
      const workers: FakeWorker[] = []
      const upscaler = createTileUpscaler(
        () => {
          const w = new FakeWorker()
          workers.push(w)
          return w as unknown as Worker
        },
        { idleTerminateMs: IDLE_WORKER_TERMINATE_MS },
      )

      const img = makeReadyImage(708, 1000)

      // 1. Complete a job, release session -> Worker stays alive for 29.9s, then auto-terminates at 30s
      const job1 = upscaler.upscale({
        image: img,
        uvRect: { sx: 0, sy: 0, sw: 0.4, sh: 0.4 },
        targetWidth: 1000,
        targetHeight: 1000,
      })
      await vi.waitFor(() => {
        expect(workers).toHaveLength(1)
        expect(workers[0]!.posted).toHaveLength(1)
      })
      const msg1 = workers[0]!.posted[0]!.msg
      if (msg1.type === 'upscale') {
        workers[0]!.emitMessage({
          type: 'result',
          jobId: msg1.jobId,
          bitmap: makeFakeBitmap(1416, 2000),
          tileCount: 15,
        })
      }
      await job1

      upscaler.releaseSession()
      expect(workers[0]!.posted.at(-1)?.msg).toEqual({ type: 'release' })
      vi.advanceTimersByTime(IDLE_WORKER_TERMINATE_MS - 100)
      expect(workers[0]!.terminate).not.toHaveBeenCalled()

      vi.advanceTimersByTime(100)
      expect(workers[0]!.terminate).toHaveBeenCalledTimes(1)

      // 2. New upscale respawns Worker #2; releaseSession + new upscale before 30s MUST cancel idle timer
      const job2 = upscaler.upscale({
        image: img,
        uvRect: { sx: 0, sy: 0, sw: 0.4, sh: 0.4 },
        targetWidth: 1000,
        targetHeight: 1000,
      })
      await vi.waitFor(() => {
        expect(workers).toHaveLength(2)
        expect(workers[1]!.posted).toHaveLength(1)
      })
      const msg2 = workers[1]!.posted[0]!.msg
      if (msg2.type === 'upscale') {
        workers[1]!.emitMessage({
          type: 'result',
          jobId: msg2.jobId,
          bitmap: makeFakeBitmap(1416, 2000),
          tileCount: 15,
        })
      }
      await job2

      upscaler.releaseSession()
      vi.advanceTimersByTime(15_000)
      expect(workers[1]!.terminate).not.toHaveBeenCalled()

      // Start job3 BEFORE the 30s deadline -> clears idle timer and reuses Worker #2
      const job3 = upscaler.upscale({
        image: img,
        uvRect: { sx: 0.2, sy: 0.2, sw: 0.4, sh: 0.4 },
        targetWidth: 1000,
        targetHeight: 1000,
      })
      await vi.waitFor(() => {
        expect(workers[1]!.posted.filter((p) => p.msg.type === 'upscale')).toHaveLength(2)
      })

      // Advancing past original 30s mark MUST NOT terminate active/reused Worker #2
      vi.advanceTimersByTime(20_000)
      expect(workers).toHaveLength(2)
      expect(workers[1]!.terminate).not.toHaveBeenCalled()

      const msg3 = workers[1]!.posted.filter((p) => p.msg.type === 'upscale')[1]!.msg
      if (msg3.type === 'upscale') {
        workers[1]!.emitMessage({
          type: 'result',
          jobId: msg3.jobId,
          bitmap: makeFakeBitmap(1416, 2000),
          tileCount: 15,
        })
      }
      await job3

      // 3. destroy() terminates immediately and clears any pending idle timer
      upscaler.releaseSession()
      upscaler.destroy()
      expect(workers[1]!.terminate).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(IDLE_WORKER_TERMINATE_MS * 2)
      expect(workers[1]!.terminate).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('tileSrWorker session release serialization & WebGPU error-scope hygiene', () => {
  const origGpu = (navigator as Navigator & { gpu?: unknown }).gpu
  const origOffscreen = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas
  const origFetch = globalThis.fetch
  const origPostMessage = self.postMessage
  const origOnMessage = self.onmessage

  afterEach(() => {
    vi.doUnmock('onnxruntime-web/webgpu')
    vi.resetModules()
    Object.defineProperty(navigator, 'gpu', { value: origGpu, configurable: true })
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = origOffscreen
    globalThis.fetch = origFetch
    self.postMessage = origPostMessage
    self.onmessage = origOnMessage
    vi.restoreAllMocks()
  })

  it('serializes release after in-flight session.run, disposes outputTensor on error-scope failure, and pairs push/pop 2:2', async () => {
    vi.resetModules()

    const posted: TileSrWorkerResponse[] = []
    self.postMessage = vi.fn<(msg: TileSrWorkerResponse) => void>((msg) => {
      posted.push(msg)
    }) as unknown as typeof self.postMessage

    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<{ features: Set<string> }>>(async () => ({
          features: new Set(['shader-f16']),
        })),
      },
      configurable: true,
    })

    globalThis.fetch = vi.fn<() => Promise<Response>>(
      async () =>
        ({
          ok: true,
          status: 200,
          clone: () => ({ arrayBuffer: async () => new ArrayBuffer(16) }),
          arrayBuffer: async () => new ArrayBuffer(16),
        }) as unknown as Response,
    ) as unknown as typeof fetch

    class MockOffscreenCanvas {
      width: number
      height: number
      constructor(w: number, h: number) {
        this.width = w
        this.height = h
      }
      getContext() {
        return {
          imageSmoothingEnabled: true,
          imageSmoothingQuality: 'high',
          drawImage: () => {},
          getImageData: (_x: number, _y: number, w: number, h: number) => ({
            data: new Uint8ClampedArray(w * h * 4).fill(220),
          }),
          putImageData: () => {},
        }
      }
      transferToImageBitmap() {
        return makeFakeBitmap(this.width, this.height)
      }
    }
    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = MockOffscreenCanvas

    const events: string[] = []
    let popCallIndex = 0
    const mockDevice = {
      addEventListener: vi.fn<() => void>(),
      removeEventListener: vi.fn<() => void>(),
      lost: new Promise<never>(() => {}),
      pushErrorScope: vi.fn<(filter: string) => void>(),
      popErrorScope: vi.fn<() => Promise<{ message: string } | null>>(async () => {
        popCallIndex += 1
        // 1st pop (validation) reports an error; 2nd pop (out-of-memory) rejects — total pops MUST remain 2!
        if (popCallIndex === 1) {
          return { message: 'validation-scope-error' }
        }
        throw new Error('oom-pop-rejected')
      }),
    }

    const inputDisposes: Array<ReturnType<typeof vi.fn<() => void>>> = []
    const outputDispose = vi.fn<() => void>()
    const extraDispose = vi.fn<() => void>()
    const sessionRelease = vi.fn<() => Promise<void>>(async () => {
      events.push('session-release')
    })

    let resolveRun!: () => void
    const runPromise = new Promise<void>((resolve) => {
      resolveRun = resolve
    })

    const mockSession = {
      inputNames: ['input'],
      outputNames: ['output'],
      inputMetadata: [{ isTensor: true, type: 'float32' }],
      outputMetadata: [{ isTensor: true, type: 'float32' }],
      run: vi.fn<() => Promise<Record<string, unknown>>>(async () => {
        events.push('run-start')
        await runPromise
        events.push('run-end')
        return {
          output: {
            type: 'float32',
            getData: async () => new Float32Array(SR_OUTPUT_TILE_SIZE * SR_OUTPUT_TILE_SIZE * 3),
            dispose: outputDispose,
          },
          extra: {
            type: 'float32',
            dispose: extraDispose,
          },
        }
      }),
      release: sessionRelease,
    }

    vi.doMock('onnxruntime-web/webgpu', () => ({
      env: {
        wasm: { numThreads: 1, proxy: false, wasmPaths: {} },
        webgpu: { adapter: null, device: Promise.resolve(mockDevice) },
      },
      Tensor: class {
        dispose = vi.fn<() => void>()
        constructor() {
          inputDisposes.push(this.dispose)
        }
      },
      InferenceSession: {
        create: vi.fn<() => Promise<typeof mockSession>>(async () => mockSession),
      },
    }))

    await import('@/workers/tileSrWorker')
    const handler = self.onmessage as (e: MessageEvent<TileSrWorkerRequest>) => void
    expect(typeof handler).toBe('function')

    const inputBitmap = makeFakeBitmap(128, 128)
    handler(
      new MessageEvent<TileSrWorkerRequest>('message', {
        data: { type: 'upscale', jobId: 1, bitmap: inputBitmap },
      }),
    )

    await vi.waitFor(() => {
      expect(events).toContain('run-start')
    })

    // Send 'release' while session.run() is STILL in flight — MUST NOT call session.release() yet!
    handler(new MessageEvent<TileSrWorkerRequest>('message', { data: { type: 'release' } }))
    expect(sessionRelease).not.toHaveBeenCalled()

    // Unblock session.run() -> error scope reports validation failure, tensors disposed, then release runs AFTER run-end
    resolveRun()
    await vi.waitFor(() => {
      expect(sessionRelease).toHaveBeenCalledTimes(1)
    })

    expect(events).toEqual(['run-start', 'run-end', 'session-release'])
    expect(inputDisposes).toHaveLength(1)
    expect(inputDisposes[0]).toHaveBeenCalledTimes(1)
    expect(outputDispose).toHaveBeenCalledTimes(1)
    expect(extraDispose).toHaveBeenCalledTimes(1)
    // Exact 2:2 push/pop error-scope pairing even when 2nd popErrorScope rejects
    expect(mockDevice.pushErrorScope).toHaveBeenCalledTimes(2)
    expect(mockDevice.popErrorScope).toHaveBeenCalledTimes(2)
    expect(posted.some((m) => m.type === 'error' && m.reason === 'validation-scope-error')).toBe(
      true,
    )
  })

  it('releases late-created session when release arrives while InferenceSession.create() is in flight', async () => {
    vi.resetModules()

    const posted: TileSrWorkerResponse[] = []
    self.postMessage = vi.fn<(msg: TileSrWorkerResponse) => void>((msg) => {
      posted.push(msg)
    }) as unknown as typeof self.postMessage

    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: vi.fn<() => Promise<{ features: Set<string> }>>(async () => ({
          features: new Set(['shader-f16']),
        })),
      },
      configurable: true,
    })

    globalThis.fetch = vi.fn<() => Promise<Response>>(
      async () =>
        ({
          ok: true,
          status: 200,
          clone: () => ({ arrayBuffer: async () => new ArrayBuffer(16) }),
          arrayBuffer: async () => new ArrayBuffer(16),
        }) as unknown as Response,
    ) as unknown as typeof fetch

    ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {
      width: number
      height: number
      constructor(w: number, h: number) {
        this.width = w
        this.height = h
      }
      getContext() {
        return {
          imageSmoothingEnabled: true,
          imageSmoothingQuality: 'high',
          drawImage: () => {},
          getImageData: (_x: number, _y: number, w: number, h: number) => ({
            data: new Uint8ClampedArray(w * h * 4).fill(220),
          }),
          putImageData: () => {},
        }
      }
    }

    const lateSessionRelease = vi.fn<() => Promise<void>>(async () => {})
    let resolveCreate!: (sess: Record<string, unknown>) => void
    const createSpy = vi.fn<() => Promise<Record<string, unknown>>>(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve
        }),
    )

    vi.doMock('onnxruntime-web/webgpu', () => ({
      env: {
        wasm: { numThreads: 1, proxy: false, wasmPaths: {} },
        webgpu: { adapter: null, device: Promise.resolve(null) },
      },
      Tensor: class {
        dispose = vi.fn<() => void>()
      },
      InferenceSession: {
        create: createSpy,
      },
    }))

    await import('@/workers/tileSrWorker')
    const handler = self.onmessage as (e: MessageEvent<TileSrWorkerRequest>) => void

    handler(
      new MessageEvent<TileSrWorkerRequest>('message', {
        data: { type: 'upscale', jobId: 1, bitmap: makeFakeBitmap(128, 128) },
      }),
    )

    await vi.waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(1)
    })

    // Send release BEFORE InferenceSession.create() resolves
    handler(new MessageEvent<TileSrWorkerRequest>('message', { data: { type: 'release' } }))

    resolveCreate({
      inputNames: ['input'],
      outputNames: ['output'],
      inputMetadata: [{ isTensor: true, type: 'float16' }],
      outputMetadata: [{ isTensor: true, type: 'float16' }],
      run: vi.fn<() => Promise<Record<string, unknown>>>(),
      release: lateSessionRelease,
    })

    await vi.waitFor(() => {
      expect(lateSessionRelease).toHaveBeenCalledTimes(1)
    })
    expect(posted.some((m) => m.type === 'result')).toBe(false)
  })

  it('passes explicit shader-f16 GPUDevice to ORT EP options and evicts legacy v1 model cache bucket', async () => {
    vi.resetModules()

    const origCaches = (globalThis as { caches?: unknown }).caches
    const origImageData = (globalThis as { ImageData?: unknown }).ImageData
    const deletedBuckets: string[] = []
    const mockCache = {
      match: vi.fn<() => Promise<undefined>>(async () => undefined),
      put: vi.fn<() => Promise<void>>(async () => {}),
      keys: vi.fn<() => Promise<Request[]>>(async () => []),
      delete: vi.fn<() => Promise<boolean>>(async () => true),
    }
    ;(globalThis as { caches?: unknown }).caches = {
      keys: vi.fn<() => Promise<string[]>>(async () => [
        'comic-shelf:sr-models:v1',
        'unrelated-cache',
      ]),
      delete: vi.fn<(name: string) => Promise<boolean>>(async (name) => {
        deletedBuckets.push(name)
        return true
      }),
      open: vi.fn<() => Promise<typeof mockCache>>(async () => mockCache),
    }
    ;(globalThis as { ImageData?: unknown }).ImageData = class {
      data: Uint8ClampedArray
      width: number
      height: number
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data
        this.width = width
        this.height = height
      }
    }

    try {
      const posted: TileSrWorkerResponse[] = []
      self.postMessage = vi.fn<(msg: TileSrWorkerResponse) => void>((msg) => {
        posted.push(msg)
      }) as unknown as typeof self.postMessage

      const mockExplicitDevice = {
        addEventListener: vi.fn<() => void>(),
        removeEventListener: vi.fn<() => void>(),
        lost: new Promise<never>(() => {}),
        pushErrorScope: vi.fn<() => void>(),
        popErrorScope: vi.fn<() => Promise<null>>(async () => null),
      }
      const requestDeviceSpy = vi.fn<
        (desc?: GPUDeviceDescriptor) => Promise<typeof mockExplicitDevice>
      >(async () => mockExplicitDevice)

      Object.defineProperty(navigator, 'gpu', {
        value: {
          requestAdapter: vi.fn<
            () => Promise<{
              features: Set<string>
              requestDevice: typeof requestDeviceSpy
            }>
          >(async () => ({
            features: new Set(['shader-f16', 'subgroups']),
            requestDevice: requestDeviceSpy,
          })),
        },
        configurable: true,
      })

      globalThis.fetch = vi.fn<() => Promise<Response>>(
        async () =>
          ({
            ok: true,
            status: 200,
            clone: () => ({ arrayBuffer: async () => new ArrayBuffer(16) }),
            arrayBuffer: async () => new ArrayBuffer(16),
          }) as unknown as Response,
      ) as unknown as typeof fetch

      ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {
        width: number
        height: number
        constructor(w: number, h: number) {
          this.width = w
          this.height = h
        }
        getContext() {
          return {
            imageSmoothingEnabled: true,
            imageSmoothingQuality: 'high',
            drawImage: () => {},
            getImageData: (_x: number, _y: number, w: number, h: number) => ({
              data: new Uint8ClampedArray(w * h * 4).fill(220),
            }),
            putImageData: () => {},
          }
        }
        transferToImageBitmap() {
          return makeFakeBitmap(this.width, this.height)
        }
      }

      const capturedSessionOptions: Array<Record<string, unknown>> = []
      const mockSession = {
        inputNames: ['input'],
        outputNames: ['output'],
        inputMetadata: [{ isTensor: true, type: 'float32' }],
        outputMetadata: [{ isTensor: true, type: 'float32' }],
        run: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          output: {
            type: 'float32',
            getData: async () => new Float32Array(SR_OUTPUT_TILE_SIZE * SR_OUTPUT_TILE_SIZE * 3),
            dispose: vi.fn<() => void>(),
          },
        })),
        release: vi.fn<() => Promise<void>>(async () => {}),
      }

      vi.doMock('onnxruntime-web/webgpu', () => ({
        env: {
          wasm: { numThreads: 1, proxy: false, wasmPaths: {} },
          webgpu: { adapter: null, device: null },
        },
        Tensor: class {
          dispose = vi.fn<() => void>()
        },
        InferenceSession: {
          create: vi.fn<
            (_bytes: Uint8Array, opts: Record<string, unknown>) => Promise<typeof mockSession>
          >(async (_bytes, opts) => {
            capturedSessionOptions.push(opts)
            return mockSession
          }),
        },
      }))

      await import('@/workers/tileSrWorker')
      const handler = self.onmessage as (e: MessageEvent<TileSrWorkerRequest>) => void
      handler(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 1, bitmap: makeFakeBitmap(128, 128) },
        }),
      )

      await vi.waitFor(() => {
        expect(posted.some((m) => m.type === 'result')).toBe(true)
      })

      expect(deletedBuckets).toEqual(['comic-shelf:sr-models:v1'])
      expect(requestDeviceSpy).toHaveBeenCalledWith({
        requiredFeatures: ['shader-f16', 'subgroups'],
      })
      expect(capturedSessionOptions).toHaveLength(1)
      const eps = capturedSessionOptions[0]!.executionProviders as Array<Record<string, unknown>>
      expect(eps[0]).toMatchObject({
        name: 'webgpu',
        device: mockExplicitDevice,
        storageBufferCacheMode: 'simple',
      })
    } finally {
      ;(globalThis as { caches?: unknown }).caches = origCaches
      ;(globalThis as { ImageData?: unknown }).ImageData = origImageData
    }
  })

  it('survives throwing caches getter, tracks device.lost immediately when acquireWebGpuDevice succeeds before create fails, and falls back when requestDevice rejects', async () => {
    vi.resetModules()

    const origCachesDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'caches')
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      get() {
        throw new Error('SecurityError: caches unavailable')
      },
    })

    try {
      const posted: TileSrWorkerResponse[] = []
      self.postMessage = vi.fn<(msg: TileSrWorkerResponse) => void>((msg) => {
        posted.push(msg)
      }) as unknown as typeof self.postMessage

      let resolveDeviceLost!: (info: { reason: string }) => void
      const lostPromise = new Promise<{ reason: string }>((resolve) => {
        resolveDeviceLost = resolve
      })
      const mockDevice = {
        addEventListener: vi.fn<() => void>(),
        removeEventListener: vi.fn<() => void>(),
        lost: lostPromise,
        pushErrorScope: vi.fn<() => void>(),
        popErrorScope: vi.fn<() => Promise<null>>(async () => null),
      }
      // 1st call (with subgroups) rejects; 2nd call (shader-f16 fallback) returns mockDevice
      const requestDeviceSpy = vi
        .fn<(desc?: GPUDeviceDescriptor) => Promise<typeof mockDevice>>()
        .mockRejectedValueOnce(new Error('subgroups-rejected'))
        .mockResolvedValueOnce(mockDevice)

      Object.defineProperty(navigator, 'gpu', {
        value: {
          requestAdapter: vi.fn<
            () => Promise<{
              features: Set<string>
              requestDevice: typeof requestDeviceSpy
            }>
          >(async () => ({
            features: new Set(['shader-f16', 'subgroups']),
            requestDevice: requestDeviceSpy,
          })),
        },
        configurable: true,
      })

      globalThis.fetch = vi.fn<() => Promise<Response>>(
        async () =>
          ({
            ok: true,
            status: 200,
            clone: () => ({ arrayBuffer: async () => new ArrayBuffer(16) }),
            arrayBuffer: async () => new ArrayBuffer(16),
          }) as unknown as Response,
      ) as unknown as typeof fetch

      ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {
        width: number
        height: number
        constructor(w: number, h: number) {
          this.width = w
          this.height = h
        }
        getContext() {
          return {
            imageSmoothingEnabled: true,
            imageSmoothingQuality: 'high',
            drawImage: () => {},
            getImageData: (_x: number, _y: number, w: number, h: number) => ({
              data: new Uint8ClampedArray(w * h * 4).fill(220),
            }),
            putImageData: () => {},
          }
        }
      }

      vi.doMock('onnxruntime-web/webgpu', () => ({
        env: {
          wasm: { numThreads: 1, proxy: false, wasmPaths: {} },
          webgpu: { adapter: null, device: null },
        },
        Tensor: class {
          dispose = vi.fn<() => void>()
        },
        InferenceSession: {
          // Reject create AFTER acquireWebGpuDevice cached mockDevice
          create: vi.fn<() => Promise<never>>(async () => {
            throw new Error('create-failed-mid-init')
          }),
        },
      }))

      await import('@/workers/tileSrWorker')
      const handler = self.onmessage as (e: MessageEvent<TileSrWorkerRequest>) => void
      handler(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 1, bitmap: makeFakeBitmap(128, 128) },
        }),
      )

      // Model fetch succeeded despite throwing caches getter, subgroups fallback acquired device, create rejected cleanly
      await vi.waitFor(() => {
        expect(
          posted.some((m) => m.type === 'error' && m.reason === 'create-failed-mid-init'),
        ).toBe(true)
      })
      expect(requestDeviceSpy).toHaveBeenCalledTimes(2)

      // Even though create failed before ensureSession completed, device.lost MUST STILL fire handleFatalDeviceLoss!
      resolveDeviceLost({ reason: 'destroyed' })
      await vi.waitFor(() => {
        expect(
          posted.some(
            (m) => m.type === 'device-lost' && m.reason === 'webgpu-device-lost:destroyed',
          ),
        ).toBe(true)
      })
    } finally {
      if (origCachesDescriptor) {
        Object.defineProperty(globalThis, 'caches', origCachesDescriptor)
      } else {
        delete (globalThis as { caches?: unknown }).caches
      }
    }
  })
})
