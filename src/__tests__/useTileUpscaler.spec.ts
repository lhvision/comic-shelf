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
  IDLE_SESSION_RELEASE_MS,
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
      maxOutDim: FULL_PAGE_SR_DESKTOP_MAX_OUT_DIM,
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
        maxOutDim: FULL_PAGE_SR_DESKTOP_MAX_OUT_DIM,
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

  it('terminates and respawns Worker on fatalWasmInit without resetting WebGPU shader-f16 capability cache', async () => {
    installWebGpuEnv(true)
    const requestAdapterSpy = (
      navigator as Navigator & { gpu: { requestAdapter: ReturnType<typeof vi.fn> } }
    ).gpu.requestAdapter
    const workers: FakeWorker[] = []
    const upscaler = createTileUpscaler(() => {
      const w = new FakeWorker()
      workers.push(w)
      return w as unknown as Worker
    })

    const img = makeReadyImage(800, 1200)
    const failedJob = upscaler.upscale({
      image: img,
      uvRect: { sx: 0, sy: 0, sw: 0.4, sh: 0.3 },
      targetWidth: 1000,
      targetHeight: 1000,
    })

    await vi.waitFor(() => {
      expect(workers).toHaveLength(1)
      expect(workers[0]!.posted).toHaveLength(1)
    })
    const job1Msg = workers[0]!.posted[0]!.msg
    const job1Id = job1Msg.type === 'upscale' ? job1Msg.jobId : -1

    workers[0]!.emitMessage({
      type: 'error',
      jobId: job1Id,
      reason: 'wasm-init-failed',
      fatalDeviceLost: false,
      fatalWasmInit: true,
    })

    expect(await failedJob).toEqual({ ok: false, reason: 'wasm-init-failed' })
    expect(workers[0]!.terminate).toHaveBeenCalledTimes(1)
    expect(requestAdapterSpy).toHaveBeenCalledTimes(1)

    // Next retry spawns fresh Worker #2 cleanly and reuses cached shader-f16 probe
    const retryJob = upscaler.upscale({
      image: img,
      uvRect: { sx: 0, sy: 0, sw: 0.4, sh: 0.3 },
      targetWidth: 1000,
      targetHeight: 1000,
    })
    await vi.waitFor(() => {
      expect(workers).toHaveLength(2)
      expect(workers[1]!.posted).toHaveLength(1)
    })
    expect(requestAdapterSpy).toHaveBeenCalledTimes(1)

    const job2Msg = workers[1]!.posted[0]!.msg
    const job2Id = job2Msg.type === 'upscale' ? job2Msg.jobId : -1
    const goodBitmap = makeFakeBitmap(640, 720)
    workers[1]!.emitMessage({ type: 'result', jobId: job2Id, bitmap: goodBitmap, tileCount: 2 })
    expect((await retryJob).ok).toBe(true)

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

  it('uses two-stage markIdle countdown (warm session grace -> release -> Worker terminate) and delivers async encoded-cache Blobs after result', async () => {
    installWebGpuEnv(true)
    vi.useFakeTimers()
    try {
      expect(IDLE_SESSION_RELEASE_MS).toBe(30_000)
      const workers: FakeWorker[] = []
      const upscaler = createTileUpscaler(
        () => {
          const w = new FakeWorker()
          workers.push(w)
          return w as unknown as Worker
        },
        {
          idleSessionReleaseMs: IDLE_SESSION_RELEASE_MS,
          idleTerminateMs: IDLE_WORKER_TERMINATE_MS,
        },
      )

      const img = makeReadyImage(708, 1000)
      const receivedBlobs: Blob[] = []
      const job1 = upscaler.upscale({
        image: img,
        uvRect: { sx: 0, sy: 0, sw: 0.4, sh: 0.4 },
        targetWidth: 1000,
        targetHeight: 1000,
        onEncodedCache: (blob) => receivedBlobs.push(blob),
      })
      await vi.waitFor(() => {
        expect(workers).toHaveLength(1)
        expect(workers[0]!.posted).toHaveLength(1)
      })
      const msg1 = workers[0]!.posted[0]!.msg
      const job1Id = msg1.type === 'upscale' ? msg1.jobId : -1
      expect(job1Id).toBeGreaterThan(0)

      workers[0]!.emitMessage({
        type: 'result',
        jobId: job1Id,
        bitmap: makeFakeBitmap(1416, 2000),
        tileCount: 15,
      })
      expect((await job1).ok).toBe(true)

      // Async encoded-cache arriving after result resolves upscale() still reaches onEncodedCache
      const cachedBlob = new Blob([new Uint8Array(1024)], { type: 'image/webp' })
      workers[0]!.emitMessage({ type: 'encoded-cache', jobId: job1Id, blob: cachedBlob })
      expect(receivedBlobs).toEqual([cachedBlob])

      // Stage 1: markIdle() keeps warm ORT session alive for 30s without posting release
      upscaler.markIdle()
      expect(workers[0]!.posted.some((p) => p.msg.type === 'release')).toBe(false)
      expect(workers[0]!.terminate).not.toHaveBeenCalled()

      vi.advanceTimersByTime(IDLE_SESSION_RELEASE_MS - 100)
      expect(workers[0]!.posted.some((p) => p.msg.type === 'release')).toBe(false)
      expect(workers[0]!.terminate).not.toHaveBeenCalled()

      // Stage 1 expires -> posts release and starts Stage 2 Worker termination countdown
      vi.advanceTimersByTime(100)
      expect(workers[0]!.posted.at(-1)?.msg).toEqual({ type: 'release' })
      expect(workers[0]!.terminate).not.toHaveBeenCalled()

      vi.advanceTimersByTime(IDLE_WORKER_TERMINATE_MS - 100)
      expect(workers[0]!.terminate).not.toHaveBeenCalled()

      vi.advanceTimersByTime(100)
      expect(workers[0]!.terminate).toHaveBeenCalledTimes(1)

      // Starting a new upscale during markIdle() grace cancels both timers and reuses warm Worker #2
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
      const job2Id = msg2.type === 'upscale' ? msg2.jobId : -1
      workers[1]!.emitMessage({
        type: 'result',
        jobId: job2Id,
        bitmap: makeFakeBitmap(1416, 2000),
        tileCount: 15,
      })
      expect((await job2).ok).toBe(true)

      upscaler.markIdle()
      vi.advanceTimersByTime(15_000)

      const job3 = upscaler.upscale({
        image: img,
        uvRect: { sx: 0.2, sy: 0.2, sw: 0.4, sh: 0.4 },
        targetWidth: 1000,
        targetHeight: 1000,
      })
      await vi.waitFor(() => {
        expect(workers[1]!.posted.filter((p) => p.msg.type === 'upscale')).toHaveLength(2)
      })
      // Advancing past original 30s mark (15s + 20s > 30s, while < 30s job watchdog) MUST NOT release or terminate reused Worker #2
      vi.advanceTimersByTime(20_000)
      expect(workers[1]!.posted.some((p) => p.msg.type === 'release')).toBe(false)
      expect(workers[1]!.terminate).not.toHaveBeenCalled()

      const msg3 = workers[1]!.posted.filter((p) => p.msg.type === 'upscale')[1]!.msg
      const job3Id = msg3.type === 'upscale' ? msg3.jobId : -1
      workers[1]!.emitMessage({
        type: 'result',
        jobId: job3Id,
        bitmap: makeFakeBitmap(1416, 2000),
        tileCount: 15,
      })
      expect((await job3).ok).toBe(true)
      upscaler.destroy()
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

  it('enforces maxOutDim in planTileGrid, hits exact 0.75 pre-scale boundary, and supports mono-channel grayscale stitching', () => {
    // Narrow tall webtoon crop: 240x2160 uses 1x10=10 <= 12 tiles, but 2160*2=4320 exceeds 4096 maxOutDim.
    // With maxOutDim=4096, planTileGrid pre-scales down smoothly (<= 4096) instead of returning a 4320px bitmap.
    const webtoonPlan = planTileGrid(240, 2160, { maxTiles: 12, maxOutDim: 4096 })
    expect(webtoonPlan.tooLarge).toBe(false)
    expect(webtoonPlan.outW).toBeLessThanOrEqual(4096)
    expect(webtoonPlan.outH).toBeLessThanOrEqual(4096)

    // Extreme narrow crop (240x3000 -> 6000px > 4096 even at 0.75x = 4500px) MUST reject via tooLarge
    const oversizedPlan = planTileGrid(240, 3000, { maxTiles: 20, maxOutDim: 4096 })
    expect(oversizedPlan.tooLarge).toBe(true)
    expect(oversizedPlan.tiles).toHaveLength(0)

    // Exact 0.75x boundary: 650x650 with maxTiles=4 requires <= 488x488 (2x2 tiles).
    // 650 * 0.76 = 494 (3x3=9 > 4), whereas 650 * 0.75 = 487 (2x2=4 <= 4) — MUST succeed!
    const boundaryPlan = planTileGrid(650, 650, { maxTiles: 4 })
    expect(boundaryPlan.tooLarge).toBe(false)
    expect(boundaryPlan.procW).toBe(487)
    expect(boundaryPlan.cols * boundaryPlan.rows).toBe(4)

    // Mono-channel grayscale accumulation buffer (1/3 Float32Array footprint) matches 3-channel output
    const outW = 16
    const outH = 16
    const tileSpec = {
      col: 0,
      row: 0,
      x: 0,
      y: 0,
      validW: 8,
      validH: 8,
      hasLeftNeighbor: false,
      hasRightNeighbor: false,
      hasTopNeighbor: false,
      hasBottomNeighbor: false,
    }
    const plane = 16 * 16
    const fakeOut = new Float32Array(plane * 3)
    fakeOut.fill(0.5, 0, plane) // R
    fakeOut.fill(0.5, plane, plane * 2) // G
    fakeOut.fill(0.5, plane * 2, plane * 3) // B

    const monoAcc = new Float32Array(outW * outH)
    const monoWeight = new Float32Array(outW * outH)
    const ok = accumulateTileOutput(fakeOut, tileSpec, outW, outH, monoAcc, monoWeight, {
      scale: 2,
      overlap: 0,
      outputTileSize: 16,
      forceGrayscale: true,
    })
    expect(ok).toBe(true)
    const monoRgba = finalizeStitchedRgba(monoAcc, monoWeight, outW, outH)
    expect(monoRgba[0]).toBe(128)
    expect(monoRgba[1]).toBe(128)
    expect(monoRgba[2]).toBe(128)
    expect(monoRgba[3]).toBe(255)
  })

  it('renews watchdog on per-tile processing heartbeats without killing long multi-tile jobs and deduplicates onStatus', async () => {
    vi.useFakeTimers()
    const origGpuDescriptor = Object.getOwnPropertyDescriptor(navigator, 'gpu')
    const origCreateImageBitmap = (globalThis as { createImageBitmap?: unknown }).createImageBitmap
    const origOffscreenCanvas = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas
    const origWorker = (globalThis as { Worker?: unknown }).Worker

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
    ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = vi.fn<
      () => Promise<ImageBitmap>
    >(async () => makeFakeBitmap(400, 400))
    resetWebGpuF16SupportCache()

    try {
      let workerInstance!: FakeWorker
      const upscaler = createTileUpscaler(
        () => {
          workerInstance = new FakeWorker()
          return workerInstance as unknown as Worker
        },
        { jobTimeoutMs: 500 },
      )

      const statuses: string[] = []
      const img = makeReadyImage(400, 400)
      const promise = upscaler.upscale({
        image: img,
        uvRect: { sx: 0, sy: 0, sw: 1, sh: 1 },
        targetWidth: 1000,
        targetHeight: 1000,
        maxTextureDimension2D: 8192,
        onStatus: (s) => statuses.push(s),
      })

      await vi.advanceTimersByTimeAsync(0)
      const req = workerInstance.posted[0]?.msg as Extract<TileSrWorkerRequest, { type: 'upscale' }>
      expect(req.type).toBe('upscale')
      expect(req.maxOutDim).toBe(4608)

      // Emit 4 heartbeats spaced 300ms apart (total 1200ms > 500ms jobTimeoutMs): watchdog MUST keep renewing
      for (let i = 0; i < 4; i++) {
        workerInstance.emitMessage({
          type: 'status',
          jobId: req.jobId,
          status: 'processing',
          completedTiles: i,
          totalTiles: 4,
        })
        await vi.advanceTimersByTimeAsync(300)
      }

      expect(workerInstance.terminate).not.toHaveBeenCalled()
      expect(statuses).toEqual(['processing'])

      workerInstance.emitMessage({
        type: 'result',
        jobId: req.jobId,
        bitmap: makeFakeBitmap(800, 800),
        tileCount: 4,
      })

      const result = await promise
      expect(result.ok).toBe(true)
      upscaler.destroy()
    } finally {
      vi.useRealTimers()
      if (origGpuDescriptor) {
        Object.defineProperty(navigator, 'gpu', origGpuDescriptor)
      } else {
        delete (navigator as { gpu?: unknown }).gpu
      }
      ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = origCreateImageBitmap
      ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = origOffscreenCanvas
      ;(globalThis as { Worker?: unknown }).Worker = origWorker
      resetWebGpuF16SupportCache()
    }
  })

  it('rejects HTML 200 responses without caching, evicts corrupted cached model on InferenceSession.create failure, and emits skipped for cancelled queued jobs', async () => {
    vi.resetModules()

    const origCaches = (globalThis as { caches?: unknown }).caches
    const origImageData = (globalThis as { ImageData?: unknown }).ImageData
    const deletedKeys: string[] = []
    let cachedEntry: Response | undefined = {
      ok: true,
      status: 200,
      headers: { get: () => 'application/octet-stream' },
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
    } as unknown as Response

    const mockCache = {
      match: vi.fn<() => Promise<Response | undefined>>(async () => cachedEntry),
      put: vi.fn<() => Promise<void>>(async () => {}),
      keys: vi.fn<() => Promise<Request[]>>(async () => []),
      delete: vi.fn<(key: string) => Promise<boolean>>(async (key) => {
        deletedKeys.push(key)
        cachedEntry = undefined
        return true
      }),
    }
    ;(globalThis as { caches?: unknown }).caches = {
      keys: vi.fn<() => Promise<string[]>>(async () => ['comic-shelf:sr-models:v2']),
      delete: vi.fn<() => Promise<boolean>>(async () => true),
      open: vi.fn<() => Promise<typeof mockCache>>(async () => mockCache),
    }

    try {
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
            headers: { get: () => 'text/html; charset=utf-8' },
            clone: () => ({
              arrayBuffer: async () => new TextEncoder().encode('<html></html>').buffer,
            }),
            arrayBuffer: async () => new TextEncoder().encode('<html></html>').buffer,
          }) as unknown as Response,
      ) as unknown as typeof fetch

      ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {
        width = 128
        height = 128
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
          create: vi.fn<() => Promise<never>>(async () => {
            throw new Error('corrupted-onnx-protobuf')
          }),
        },
      }))

      await import('@/workers/tileSrWorker')
      const handler = self.onmessage as (e: MessageEvent<TileSrWorkerRequest>) => void

      // 1) Corrupted cached entry causes InferenceSession.create to throw -> MUST evict poisoned entry from Cache API
      handler(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 1, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      await vi.waitFor(() => {
        expect(
          posted.some(
            (m) => m.type === 'error' && m.jobId === 1 && m.reason === 'corrupted-onnx-protobuf',
          ),
        ).toBe(true)
      })
      expect(deletedKeys.length).toBeGreaterThanOrEqual(1)
      expect(mockCache.put).not.toHaveBeenCalled()

      // 2) Next fetch returns 200 text/html SPA fallback -> MUST reject with model-fetch-invalid-html and NEVER cache
      handler(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 2, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      await vi.waitFor(() => {
        expect(
          posted.some(
            (m) => m.type === 'error' && m.jobId === 2 && m.reason === 'model-fetch-invalid-html',
          ),
        ).toBe(true)
      })
      expect(mockCache.put).not.toHaveBeenCalled()

      // 3) Cancelling a queued job while another job is busy MUST emit skipped(cancelled)
      let releaseSlowFetch: (() => void) | null = null
      globalThis.fetch = vi.fn<() => Promise<Response>>(
        () =>
          new Promise<Response>((resolve) => {
            releaseSlowFetch = () =>
              resolve({
                ok: false,
                status: 500,
              } as unknown as Response)
          }),
      ) as unknown as typeof fetch

      handler(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 3, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      await vi.waitFor(() => {
        expect(releaseSlowFetch).not.toBeNull()
      })
      handler(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 4, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      handler(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'cancel', jobId: 4 },
        }),
      )
      expect(
        posted.some((m) => m.type === 'skipped' && m.jobId === 4 && m.reason === 'cancelled'),
      ).toBe(true)
      releaseSlowFetch!()
      await vi.waitFor(() => {
        expect(posted.some((m) => m.type !== 'device-lost' && m.jobId === 3)).toBe(true)
      })
    } finally {
      ;(globalThis as { caches?: unknown }).caches = origCaches
      ;(globalThis as { ImageData?: unknown }).ImageData = origImageData
    }
  })

  it('reuses NCHW tile buffer across interior/padded tiles in extractTileToNchw and passes releaseData=true to output.getData in tileSrWorker', async () => {
    // 1. Interior no-pad fast path + reusableBuffer identity check
    const imgW = 300
    const imgH = 300
    const rgba = new Uint8ClampedArray(imgW * imgH * 4)
    for (let y = 0; y < imgH; y++) {
      for (let x = 0; x < imgW; x++) {
        const idx = (y * imgW + x) * 4
        rgba[idx] = x % 256
        rgba[idx + 1] = y % 256
        rgba[idx + 2] = 128
        rgba[idx + 3] = 255
      }
    }
    const plan = planTileGrid(imgW, imgH, { tileSize: 256, overlap: 24 })
    expect(plan.tiles.length).toBeGreaterThan(1)

    const buf1 = extractTileToNchw(rgba, imgW, imgH, plan.tiles[0]!, 'float32', 256)
    const buf2 = extractTileToNchw(rgba, imgW, imgH, plan.tiles[1]!, 'float32', 256, buf1)
    expect(buf2).toBe(buf1)
    const tile1 = plan.tiles[1]!
    const plane = 256 * 256
    // Verify top-left pixel of tile 1 matches source (tile1.x, tile1.y)
    expect(buf2[0]).toBeCloseTo((tile1.x % 256) / 255, 5)
    expect(buf2[plane]).toBeCloseTo((tile1.y % 256) / 255, 5)
    expect(buf2[plane * 2]).toBeCloseTo(128 / 255, 5)

    // 2. tileSrWorker passes releaseData=true to primaryOut.getData and reuses single input buffer across tiles
    vi.resetModules()
    const origImageData = (globalThis as { ImageData?: unknown }).ImageData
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
              data: new Uint8ClampedArray(w * h * 4).fill(200),
            }),
            putImageData: () => {},
          }
        }
        transferToImageBitmap() {
          return makeFakeBitmap(this.width, this.height)
        }
      }

      const tensorDataRefs: unknown[] = []
      const getDataArgs: unknown[][] = []
      const mockSession = {
        inputNames: ['input'],
        outputNames: ['output'],
        inputMetadata: [{ isTensor: true, type: 'float32' }],
        outputMetadata: [{ isTensor: true, type: 'float32' }],
        run: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
          output: {
            type: 'float32',
            getData: vi.fn<(...args: unknown[]) => Promise<Float32Array>>(async (...args) => {
              getDataArgs.push(args)
              return new Float32Array(SR_OUTPUT_TILE_SIZE * SR_OUTPUT_TILE_SIZE * 3)
            }),
            dispose: vi.fn<() => void>(),
          },
        })),
        release: vi.fn<() => Promise<void>>(async () => {}),
      }

      vi.doMock('onnxruntime-web/webgpu', () => ({
        env: {
          wasm: { numThreads: 1, proxy: false, wasmPaths: {} },
          webgpu: { adapter: null, device: Promise.resolve(null) },
        },
        Tensor: class {
          dispose = vi.fn<() => void>()
          constructor(_type: string, data: unknown) {
            tensorDataRefs.push(data)
          }
        },
        InferenceSession: {
          create: vi.fn<() => Promise<typeof mockSession>>(async () => mockSession),
        },
      }))

      await import('@/workers/tileSrWorker')
      const handler = self.onmessage as (e: MessageEvent<TileSrWorkerRequest>) => void
      // 300x300 triggers 2x2 = 4 tiles
      handler(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 1, bitmap: makeFakeBitmap(300, 300) },
        }),
      )

      await vi.waitFor(() => {
        expect(posted.some((m) => m.type === 'result')).toBe(true)
      })
      expect(tensorDataRefs).toHaveLength(4)
      expect(tensorDataRefs[1]).toBe(tensorDataRefs[0])
      expect(tensorDataRefs[2]).toBe(tensorDataRefs[0])
      expect(tensorDataRefs[3]).toBe(tensorDataRefs[0])
      expect(getDataArgs).toHaveLength(4)
      expect(getDataArgs.every((args) => args[0] === true)).toBe(true)
    } finally {
      ;(globalThis as { ImageData?: unknown }).ImageData = origImageData
    }
  })

  it('lazily caches .wasm alongside .onnx in Cache API, passes and clears wasmBinary, reuses cache on cold Worker start, and evicts corrupted cached wasm', async () => {
    vi.resetModules()

    const origCaches = (globalThis as { caches?: unknown }).caches
    const origImageData = (globalThis as { ImageData?: unknown }).ImageData
    const validWasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
    const validModelBytes = new Uint8Array([0x08, 0x07, 0x12, 0x04, 0x54, 0x45, 0x53, 0x54])

    const makeResponse = (bytes: Uint8Array, contentType: string): Response =>
      ({
        ok: true,
        status: 200,
        headers: { get: () => contentType },
        clone: () => makeResponse(bytes, contentType),
        arrayBuffer: async () => bytes.slice().buffer,
      }) as unknown as Response

    const staleWasmUrl = 'http://localhost/assets/ort-wasm-oldhash.wasm'
    const staleModelUrl = 'http://localhost/assets/model-oldhash.onnx'
    const cacheMap = new Map<string, Response>([
      [staleWasmUrl, makeResponse(validWasmBytes, 'application/wasm')],
      [staleModelUrl, makeResponse(validModelBytes, 'application/octet-stream')],
    ])

    const mockCache = {
      match: vi.fn<(key: string | Request) => Promise<Response | undefined>>(async (key) => {
        const url = typeof key === 'string' ? key : key.url
        return cacheMap.get(url)
      }),
      put: vi.fn<(key: string | Request, res: Response) => Promise<void>>(async (key, res) => {
        const url = typeof key === 'string' ? key : key.url
        cacheMap.set(url, res)
      }),
      keys: vi.fn<() => Promise<Request[]>>(async () =>
        Array.from(cacheMap.keys(), (url) => ({ url }) as unknown as Request),
      ),
      delete: vi.fn<(key: string | Request) => Promise<boolean>>(async (key) => {
        const url = typeof key === 'string' ? key : key.url
        return cacheMap.delete(url)
      }),
    }
    ;(globalThis as { caches?: unknown }).caches = {
      keys: vi.fn<() => Promise<string[]>>(async () => ['comic-shelf:sr-models:v2']),
      delete: vi.fn<() => Promise<boolean>>(async () => true),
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

      Object.defineProperty(navigator, 'gpu', {
        value: {
          requestAdapter: vi.fn<() => Promise<{ features: Set<string> }>>(async () => ({
            features: new Set(['shader-f16']),
          })),
        },
        configurable: true,
      })

      const fetchSpy = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        if (url.includes('.wasm')) {
          return makeResponse(validWasmBytes, 'application/wasm')
        }
        return makeResponse(validModelBytes, 'application/octet-stream')
      })
      globalThis.fetch = fetchSpy as unknown as typeof fetch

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

      const ortEnv = {
        wasm: {
          numThreads: 1,
          proxy: false,
          wasmPaths: {} as Record<string, string>,
          wasmBinary: undefined as Uint8Array | undefined,
        },
        webgpu: { adapter: null as unknown, device: Promise.resolve(null) },
      }
      const capturedWasmBinaries: Array<Uint8Array | undefined> = []
      let shouldFailCreate = false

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
        env: ortEnv,
        Tensor: class {
          dispose = vi.fn<() => void>()
        },
        InferenceSession: {
          create: vi.fn<() => Promise<typeof mockSession>>(async () => {
            capturedWasmBinaries.push(ortEnv.wasm.wasmBinary)
            if (shouldFailCreate) {
              throw new Error('corrupted-wasm-or-model')
            }
            return mockSession
          }),
        },
      }))

      // 1. First cold Worker start fetches both .onnx and .wasm, passes wasmBinary, clears it, and prunes stale hashes
      await import('@/workers/tileSrWorker')
      const handler1 = self.onmessage as (e: MessageEvent<TileSrWorkerRequest>) => void
      handler1(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 1, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      await vi.waitFor(() => {
        expect(posted.some((m) => m.type === 'result' && m.jobId === 1)).toBe(true)
      })

      expect(fetchSpy).toHaveBeenCalledTimes(2)
      expect(capturedWasmBinaries[0]).toBeInstanceOf(Uint8Array)
      expect(Array.from(capturedWasmBinaries[0]!.slice(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d])
      expect(ortEnv.wasm.wasmBinary).toBeUndefined()
      expect(cacheMap.has(staleWasmUrl)).toBe(false)
      expect(cacheMap.has(staleModelUrl)).toBe(false)
      expect(cacheMap.size).toBe(2)

      // 2. Releasing and recreating session in the SAME Worker skips .wasm lookup completely (ortWasmInitialized=true)
      fetchSpy.mockClear()
      mockCache.match.mockClear()
      handler1(new MessageEvent<TileSrWorkerRequest>('message', { data: { type: 'release' } }))
      handler1(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 2, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      await vi.waitFor(() => {
        expect(posted.some((m) => m.type === 'result' && m.jobId === 2)).toBe(true)
      })
      expect(mockSession.release).toHaveBeenCalledTimes(1)
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(capturedWasmBinaries[1]).toBeUndefined()
      expect(mockCache.match).toHaveBeenCalledTimes(1)

      // 3. Brand new Worker cold start hits Cache API for BOTH .onnx and .wasm -> 0 fetch calls & 0 'downloading' statuses
      vi.resetModules()
      posted.length = 0
      fetchSpy.mockClear()
      capturedWasmBinaries.length = 0
      await import('@/workers/tileSrWorker')
      const handler2 = self.onmessage as (e: MessageEvent<TileSrWorkerRequest>) => void
      handler2(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 1, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      await vi.waitFor(() => {
        expect(posted.some((m) => m.type === 'result' && m.jobId === 1)).toBe(true)
      })
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(posted.some((m) => m.type === 'status' && m.status === 'downloading')).toBe(false)
      expect(capturedWasmBinaries[0]).toBeInstanceOf(Uint8Array)
      expect(Array.from(capturedWasmBinaries[0]!.slice(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d])
      expect(ortEnv.wasm.wasmBinary).toBeUndefined()

      // 4. Corrupted cached .wasm/.onnx causing initial InferenceSession.create() failure evicts cache & emits fatalWasmInit
      vi.resetModules()
      posted.length = 0
      shouldFailCreate = true
      await import('@/workers/tileSrWorker')
      const handler3 = self.onmessage as (e: MessageEvent<TileSrWorkerRequest>) => void
      handler3(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 1, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      await vi.waitFor(() => {
        expect(
          posted.some(
            (m) =>
              m.type === 'error' &&
              m.reason === 'corrupted-wasm-or-model' &&
              m.fatalWasmInit === true &&
              m.fatalDeviceLost === false,
          ),
        ).toBe(true)
      })
      expect(cacheMap.size).toBe(0)
      expect(ortEnv.wasm.wasmBinary).toBeUndefined()

      // 5. Once ORT WASM is already initialized (ortWasmInitialized=true), a later post-release create() error does NOT emit fatalWasmInit
      vi.resetModules()
      posted.length = 0
      shouldFailCreate = false
      await import('@/workers/tileSrWorker')
      const handler4 = self.onmessage as (e: MessageEvent<TileSrWorkerRequest>) => void
      handler4(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 1, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      await vi.waitFor(() => {
        expect(posted.some((m) => m.type === 'result' && m.jobId === 1)).toBe(true)
      })
      posted.length = 0
      shouldFailCreate = true
      handler4(new MessageEvent<TileSrWorkerRequest>('message', { data: { type: 'release' } }))
      handler4(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 2, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      await vi.waitFor(() => {
        expect(
          posted.some(
            (m) =>
              m.type === 'error' &&
              m.jobId === 2 &&
              m.reason === 'corrupted-wasm-or-model' &&
              m.fatalWasmInit === undefined,
          ),
        ).toBe(true)
      })
    } finally {
      ;(globalThis as { caches?: unknown }).caches = origCaches
      ;(globalThis as { ImageData?: unknown }).ImageData = origImageData
    }
  })

  it('emits async encoded-cache after first-frame result with Safari PNG->JPEG fallback and skips encoding when a queued job arrives', async () => {
    vi.resetModules()

    const origImageData = (globalThis as { ImageData?: unknown }).ImageData
    const origCreateImageBitmap = globalThis.createImageBitmap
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

      globalThis.createImageBitmap = vi.fn<() => Promise<ImageBitmap>>(async () =>
        makeFakeBitmap(256, 256),
      ) as unknown as typeof createImageBitmap

      const requestedTypes: string[] = []
      let pauseNextEncode = false
      let releasePausedEncode: ((blob: Blob) => void) | null = null
      const largePngBlob = new Blob([new Uint8Array(2.5 * 1024 * 1024)], { type: 'image/png' })
      const jpegBlob = new Blob([new Uint8Array(1024)], { type: 'image/jpeg' })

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
        convertToBlob(opts?: { type?: string }) {
          const reqType = opts?.type ?? 'image/png'
          requestedTypes.push(reqType)
          if (pauseNextEncode) {
            pauseNextEncode = false
            return new Promise<Blob>((resolve) => {
              releasePausedEncode = resolve
            })
          }
          if (reqType === 'image/webp') {
            // Simulate Safari returning an oversized PNG fallback for WebP
            return Promise.resolve(largePngBlob)
          }
          return Promise.resolve(jpegBlob)
        }
      }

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
          webgpu: { adapter: null, device: Promise.resolve(null) },
        },
        Tensor: class {
          dispose = vi.fn<() => void>()
        },
        InferenceSession: {
          create: vi.fn<() => Promise<typeof mockSession>>(async () => mockSession),
        },
      }))

      await import('@/workers/tileSrWorker')
      const handler = self.onmessage as (e: MessageEvent<TileSrWorkerRequest>) => void

      // 1. Job 1: delivers first-frame result BEFORE encoded-cache, and falls back from large PNG -> JPEG
      handler(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 1, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      await vi.waitFor(() => {
        expect(posted.some((m) => m.type === 'encoded-cache' && m.jobId === 1)).toBe(true)
      })
      const result1Idx = posted.findIndex((m) => m.type === 'result' && m.jobId === 1)
      const cache1Idx = posted.findIndex((m) => m.type === 'encoded-cache' && m.jobId === 1)
      expect(result1Idx).toBeGreaterThanOrEqual(0)
      expect(cache1Idx).toBeGreaterThan(result1Idx)
      const cache1Msg = posted[cache1Idx]
      expect(cache1Msg?.type === 'encoded-cache' ? cache1Msg.blob.type : '').toBe('image/jpeg')
      expect(requestedTypes).toEqual(['image/webp', 'image/jpeg'])

      // 2. Job 2: memoized preferJpegCacheEncoding skips WebP probe and requests JPEG directly
      requestedTypes.length = 0
      handler(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 2, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      await vi.waitFor(() => {
        expect(posted.some((m) => m.type === 'encoded-cache' && m.jobId === 2)).toBe(true)
      })
      expect(requestedTypes).toEqual(['image/jpeg'])

      // 3. Job 3: new queued Job 4 arriving while Job 3 is encoding suppresses Job 3's encoded-cache
      pauseNextEncode = true
      handler(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 3, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      await vi.waitFor(() => {
        expect(posted.some((m) => m.type === 'result' && m.jobId === 3)).toBe(true)
        expect(releasePausedEncode).not.toBeNull()
      })

      handler(
        new MessageEvent<TileSrWorkerRequest>('message', {
          data: { type: 'upscale', jobId: 4, bitmap: makeFakeBitmap(128, 128) },
        }),
      )
      releasePausedEncode!(jpegBlob)

      await vi.waitFor(() => {
        expect(posted.some((m) => m.type === 'encoded-cache' && m.jobId === 4)).toBe(true)
      })
      expect(posted.some((m) => m.type === 'encoded-cache' && m.jobId === 3)).toBe(false)
    } finally {
      ;(globalThis as { ImageData?: unknown }).ImageData = origImageData
      globalThis.createImageBitmap = origCreateImageBitmap
    }
  })
})
