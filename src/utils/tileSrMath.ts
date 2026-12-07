/**
 * @file tileSrMath.ts
 * @description 端侧 WebGPU Tile 超分（ADR 0042 Track C 纯 3A）纯数学与像素切片拼接内核。
 *
 * 核心职责（零 DOM / Worker 副作用，便于单测全路径覆盖）：
 * 1. `planSrSourceCrop` / `isSrcRectCovered` / `mapSubRectToCoverage`：自适应规划普通单页整页 2× 推理
 *    或长条漫 15% 过扫描视口裁剪，并计算精确亚像素 `localUvRect` 支撑 0ms 平移 UV 重投影与逐像素零偏移对齐；
 * 2. `shouldSkipSrForHighRes`：当源图可见区像素密度已达目标画布物理像素 95% 以上时自动短路跳过，
 *    避免对原生高清页做无益的先放大再缩小；
 * 3. `planTileGrid`：将源图裁剪区切分为静态 `256×256`、含 `24px` 重叠区的瓦片网格，
 *    控制顺序推理瓦片预算并杜绝低于 `0.75×` 的预下采样劣化；
 * 4. `extractTileToNchw` / `isCropGrayscale`：采用边界复制填充（Edge-Replicate Padding，严禁黑边零填充）提取 NCHW `[0, 1]`
 *    张量，整幅裁剪区统一判定纯黑白漫画并自动适配原生 `Float16Array` / `Uint16Array` / `Float32Array`；
 * 5. `accumulateTileOutput` / `finalizeStitchedRgba`：对 2× 输出执行 $C^1$ 升余弦重叠羽化融合、
 *    非有限值（NaN/Inf）检测与黑白漫画零色偏亮度投影，杜绝接缝与彩边。
 */

import { clamp, toFiniteNumber } from '@/utils/math'
import type { NormalizedUvRect } from '@/utils/canvasBackingGuard'

/** 静态模型输入瓦片边长（px） */
export const SR_TILE_SIZE = 256

/** 源图相邻瓦片重叠像素宽度（2× 输出羽化宽度为 `48px`） */
export const SR_TILE_OVERLAP = 24

/** 超分放大倍率（2×） */
export const SR_SCALE = 2

/** 静态模型输出瓦片边长（px） */
export const SR_OUTPUT_TILE_SIZE = SR_TILE_SIZE * SR_SCALE

/** 桌面端视口裁剪默认最大顺序推理瓦片预算（每块顺序复写静态显存缓冲，峰值 VRAM 恒定 O(1)） */
export const SR_DEFAULT_MAX_TILES = 12

/** 移动端粗指针设备视口裁剪推荐瓦片上限（压低移动端总耗时与发热） */
export const SR_MOBILE_MAX_TILES = 6

/** 移动端/保守路径整页与视口 2× 超分允许的单边最大输出像素（硬对齐 WebGPU/Canvas 4096 边长红线） */
export const FULL_PAGE_SR_MAX_OUT_DIM = 4096

/** 移动端/保守路径整页 2× 超分允许的最大输出总像素面积（10 MP，严控单张驻留纹理显存 <= 40 MB） */
export const FULL_PAGE_SR_MAX_OUT_AREA = 10_000_000

/** 桌面端整页 2× 超分允许的单边最大输出像素（受硬件 `maxTextureDimension2D` 共同钳制） */
export const FULL_PAGE_SR_DESKTOP_MAX_OUT_DIM = 4608

/** 桌面端整页 2× 超分允许的最大输出总像素面积（14 MP，约 56 MB 纹理，稳居 `< 100 MB` VRAM 红线内） */
export const FULL_PAGE_SR_DESKTOP_MAX_OUT_AREA = 14_000_000

/** 桌面端整页一次性 2× 超分允许的最大瓦片数（覆盖 1280×1814=48 块、1351×1920=54 块、1500×2133=70 块等常见桌面单页） */
export const FULL_PAGE_SR_DESKTOP_MAX_TILES = 72

/** 移动端粗指针设备整页一次性 2× 超分允许的最大瓦片数 */
export const FULL_PAGE_SR_COARSE_MAX_TILES = 16

/** 长条漫/超大页视口裁剪回退时的四周过扫描扩展比例（约 15%，吸收小幅平移免重推理） */
const VIEWPORT_SR_OVERSCAN_RATIO = 0.15

/** 源图可见区相对画布物理像素的原生高清短路阈值 */
const SR_HD_SKIP_RATIO = 0.95

/** 瓦片预算紧张时允许的最低源图预处理缩放比（低于此值则直接跳过 3A 保留 B1 RCAS） */
const SR_MIN_PRE_SCALE = 0.75

/** 单像素纯黑白漫画判定的最大三通道跨度 `max(r,g,b) - min(r,g,b)`（8-bit 0..255） */
const GRAYSCALE_PIXEL_SPREAD_TOLERANCE = 10

/** 整幅裁剪区允许的最大平均有符号色偏（拦截全局暖黄/复古纸张被误判为纯黑白） */
const GRAYSCALE_MEAN_BIAS_TOLERANCE = 1.5

/** 模型输入/输出张量浮点精度 */
export type SrTensorDtype = 'float16' | 'float32'

/** 端侧 2× 超分源图规划模式：普通单页整页一次推理 vs 长条漫/超大页过扫描视口裁剪 */
export type SrSourceCropMode = 'full-page' | 'viewport-crop'

/** 自适应整页/过扫描视口裁剪规划入参 */
export interface PlanSrSourceCropOptions {
  /** GPU 硬件 `maxTextureDimension2D` 上限（缺省 4096） */
  maxTextureDimension2D?: number
  /** 是否为移动端粗指针设备（决定整页与视口瓦片预算） */
  isCoarsePointer?: boolean
  /** 可选覆写视口裁剪回退时的最大瓦片预算（缺省桌面 12 / 粗指针 6） */
  viewportMaxTiles?: number
}

/** 自适应超分源图裁剪规划结果 */
export interface SrSourceCropPlan {
  mode: SrSourceCropMode
  cropX: number
  cropY: number
  cropW: number
  cropH: number
  /** 生成的 2× 超分纹理在源图归一化 `[0..1]` 坐标系内的实际覆盖范围 */
  coverageNorm: NormalizedUvRect
  /** 本次规划对应的最大允许瓦片数预算 */
  maxTiles: number
  /** 本次规划允许的单边最大 2× 输出像素（受硬件 `maxTextureDimension2D` 共同约束） */
  maxOutDim: number
}

/** 单块静态瓦片的切片几何与邻接标记 */
export interface SrTileSpec {
  col: number
  row: number
  /** 在处理源图坐标系内的瓦片左上角 X 坐标 */
  x: number
  /** 在处理源图坐标系内的瓦片左上角 Y 坐标 */
  y: number
  /** 本瓦片覆盖的有效源像素宽（`<= tileSize`） */
  validW: number
  /** 本瓦片覆盖的有效源像素高（`<= tileSize`） */
  validH: number
  hasLeftNeighbor: boolean
  hasRightNeighbor: boolean
  hasTopNeighbor: boolean
  hasBottomNeighbor: boolean
}

/** 整幅视口裁剪区的瓦片切分计划 */
export interface SrTileGridPlan {
  cols: number
  rows: number
  /** 实际送入瓦片切分的输入宽度（不大于 `cropW`） */
  procW: number
  /** 实际送入瓦片切分的输入高度（不大于 `cropH`） */
  procH: number
  /** 拼接后的 2× 输出宽度 */
  outW: number
  /** 拼接后的 2× 输出高度 */
  outH: number
  /** 若即便缩放到 `SR_MIN_PRE_SCALE` 仍超瓦片预算，则标记跳过 */
  tooLarge: boolean
  tiles: SrTileSpec[]
}

/** 瓦片切分参数选项 */
export interface TileGridOptions {
  tileSize?: number
  overlap?: number
  maxTiles?: number
  scale?: number
  /** 可选单边最大输出像素约束（防止窄长裁剪虽未超瓦片预算却越过 `maxTextureDimension2D`） */
  maxOutDim?: number
}

/** 全局 `Float16Array` 构造器类型（Chromium 135+ / Safari 18.2+ 原生内置） */
interface Float16ArrayConstructorLike {
  new (length: number): ArrayLike<number> & { [index: number]: number; buffer: ArrayBufferLike }
}

/** 获取运行环境原生 `Float16Array` 构造器（无则返回 `null`） */
export function getNativeFloat16ArrayCtor(): Float16ArrayConstructorLike | null {
  const ctor = (globalThis as { Float16Array?: Float16ArrayConstructorLike }).Float16Array
  return typeof ctor === 'function' ? ctor : null
}

/**
 * 将有限 JS 数值编码为 IEEE-754 binary16（uint16 位模式），用于无原生 `Float16Array` 环境兜底。
 */
const f32Scratch = new Float32Array(1)
const u32Scratch = new Uint32Array(f32Scratch.buffer)

export function float32ToFloat16Bits(value: number): number {
  f32Scratch[0] = value
  const bits = u32Scratch[0]!
  const sign = (bits >>> 16) & 0x8000
  const exp = (bits >>> 23) & 0xff
  const mant = bits & 0x7fffff

  if (exp === 0xff) {
    // Inf or NaN
    return sign | 0x7c00 | (mant ? 0x0200 | (mant >>> 13) : 0)
  }

  const unbiased = exp - 127
  if (unbiased > 15) {
    return sign | 0x7c00
  }
  if (unbiased < -25) {
    return sign
  }
  if (unbiased < -14) {
    const fullMant = mant | 0x800000
    const shift = -1 - unbiased
    const halfMant = fullMant >>> shift
    const roundBit = (fullMant >>> (shift - 1)) & 1
    const sticky = fullMant & ((1 << (shift - 1)) - 1)
    const rounded = halfMant + (roundBit && (sticky || halfMant & 1) ? 1 : 0)
    return sign | rounded
  }

  const halfExp = (unbiased + 15) << 10
  const halfMant = mant >>> 13
  const roundBit = (mant >>> 12) & 1
  const sticky = mant & 0xfff
  const rounded = halfMant + (roundBit && (sticky || halfMant & 1) ? 1 : 0)
  return sign | (halfExp + rounded)
}

/**
 * 将 IEEE-754 binary16（uint16 位模式）解码为 JS 浮点数，用于无原生 `Float16Array` 环境兜底。
 */
export function float16BitsToFloat32(bits: number): number {
  const sign = (bits & 0x8000) !== 0 ? -1 : 1
  const exp = (bits >>> 10) & 0x1f
  const mant = bits & 0x03ff

  if (exp === 0) {
    if (mant === 0) return sign === -1 ? -0 : 0
    return sign * 2 ** -14 * (mant / 1024)
  }
  if (exp === 0x1f) {
    return mant === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN
  }
  return sign * 2 ** (exp - 15) * (1 + mant / 1024)
}

/**
 * 判定源图裁剪区的原生像素密度是否已经满足或超过目标画布物理像素。
 * 命中时可直接跳过 2× 超分（保留 B1 RCAS 或原生 `<img>`），避免无益的先放大再缩小。
 */
export function shouldSkipSrForHighRes(
  cropW: number,
  cropH: number,
  targetWidth: number,
  targetHeight: number,
): boolean {
  const safeTargetW = toFiniteNumber(targetWidth, 0)
  const safeTargetH = toFiniteNumber(targetHeight, 0)
  if (safeTargetW <= 0 || safeTargetH <= 0) return false
  return cropW >= safeTargetW * SR_HD_SKIP_RATIO && cropH >= safeTargetH * SR_HD_SKIP_RATIO
}

function countAxisTiles(span: number, tileSize: number, overlap: number): number {
  if (span <= tileSize) return 1
  const stride = Math.max(1, tileSize - overlap)
  return Math.ceil((span - overlap) / stride)
}

const OVERSCAN_CANDIDATE_MARGINS = [VIEWPORT_SR_OVERSCAN_RATIO, 0.1, 0.05, 0] as const

/**
 * 自适应规划端侧 2× 超分源图区域：
 * 1. 对普通漫画单页：
 *    - 桌面端满足单边 `<= min(hwLimit, 4608)`、总像素 `<= 14 MP` 且瓦片总数 `<= 72`；
 *    - 移动端粗指针严格守住单边 `<= min(hwLimit, 4096)`、总像素 `<= 10 MP` 且瓦片总数 `<= 16`；
 *    满足即一次性规划整页（`mode: 'full-page'`），后续放大态任意平移均直接从常驻 2× GPU 纹理做 0ms UV 重投影、零重复推理；
 * 2. 对长条漫或超大扫图：以当前 `activeSrcRect` 为中心尝试四边各约 15% 过扫描扩展并严格收敛在
 *    `viewportMaxTiles` 瓦片预算与保守单边红线 `min(hwLimit, 4096)` 内（`mode: 'viewport-crop'`），小幅平移同样 0ms 复用。
 */
export function planSrSourceCrop(
  imgW: number,
  imgH: number,
  activeSrcRect?: NormalizedUvRect | null,
  opts: PlanSrSourceCropOptions = {},
): SrSourceCropPlan {
  const safeW = Math.max(1, Math.floor(toFiniteNumber(imgW, 1)))
  const safeH = Math.max(1, Math.floor(toFiniteNumber(imgH, 1)))
  const hwMaxTex = toFiniteNumber(opts.maxTextureDimension2D, FULL_PAGE_SR_MAX_OUT_DIM)
  const hwLimit = hwMaxTex > 0 ? hwMaxTex : FULL_PAGE_SR_MAX_OUT_DIM
  const isCoarsePointer = Boolean(opts.isCoarsePointer)
  const maxFullOutEdge = Math.max(
    SR_OUTPUT_TILE_SIZE,
    Math.floor(
      Math.min(
        hwLimit,
        isCoarsePointer ? FULL_PAGE_SR_MAX_OUT_DIM : FULL_PAGE_SR_DESKTOP_MAX_OUT_DIM,
      ),
    ),
  )
  const maxFullOutArea = isCoarsePointer
    ? FULL_PAGE_SR_MAX_OUT_AREA
    : FULL_PAGE_SR_DESKTOP_MAX_OUT_AREA
  const fullPageMaxTiles = isCoarsePointer
    ? FULL_PAGE_SR_COARSE_MAX_TILES
    : FULL_PAGE_SR_DESKTOP_MAX_TILES
  const maxViewportOutEdge = Math.max(
    SR_OUTPUT_TILE_SIZE,
    Math.floor(Math.min(hwLimit, FULL_PAGE_SR_MAX_OUT_DIM)),
  )
  const defaultViewportBudget = isCoarsePointer ? SR_MOBILE_MAX_TILES : SR_DEFAULT_MAX_TILES
  const viewportMaxTiles = Math.max(
    1,
    Math.floor(toFiniteNumber(opts.viewportMaxTiles, defaultViewportBudget)),
  )

  const fullOutW = safeW * SR_SCALE
  const fullOutH = safeH * SR_SCALE
  const fullTileCount =
    countAxisTiles(safeW, SR_TILE_SIZE, SR_TILE_OVERLAP) *
    countAxisTiles(safeH, SR_TILE_SIZE, SR_TILE_OVERLAP)

  if (
    fullOutW <= maxFullOutEdge &&
    fullOutH <= maxFullOutEdge &&
    fullOutW * fullOutH <= maxFullOutArea &&
    fullTileCount <= fullPageMaxTiles
  ) {
    return {
      mode: 'full-page',
      cropX: 0,
      cropY: 0,
      cropW: safeW,
      cropH: safeH,
      coverageNorm: { sx: 0, sy: 0, sw: 1, sh: 1 },
      maxTiles: fullPageMaxTiles,
      maxOutDim: maxFullOutEdge,
    }
  }

  const sx = clamp(toFiniteNumber(activeSrcRect?.sx, 0), 0, 1)
  const sy = clamp(toFiniteNumber(activeSrcRect?.sy, 0), 0, 1)
  const rawSw = clamp(toFiniteNumber(activeSrcRect?.sw, 1), 0, 1 - sx)
  const rawSh = clamp(toFiniteNumber(activeSrcRect?.sh, 1), 0, 1 - sy)
  const sw = rawSw > 0 ? rawSw : 1 - sx
  const sh = rawSh > 0 ? rawSh : 1 - sy

  let chosenX = 0
  let chosenY = 0
  let chosenW = safeW
  let chosenH = safeH

  for (const margin of OVERSCAN_CANDIDATE_MARGINS) {
    const padX = sw * margin
    const padY = sh * margin
    const expX0 = clamp(sx - padX, 0, 1)
    const expY0 = clamp(sy - padY, 0, 1)
    const expX1 = clamp(sx + sw + padX, expX0, 1)
    const expY1 = clamp(sy + sh + padY, expY0, 1)

    const cropX = clamp(Math.floor(expX0 * safeW), 0, Math.max(0, safeW - 1))
    const cropY = clamp(Math.floor(expY0 * safeH), 0, Math.max(0, safeH - 1))
    const cropRight = clamp(Math.ceil(expX1 * safeW), cropX + 1, safeW)
    const cropBottom = clamp(Math.ceil(expY1 * safeH), cropY + 1, safeH)
    const cropW = Math.max(1, cropRight - cropX)
    const cropH = Math.max(1, cropBottom - cropY)

    chosenX = cropX
    chosenY = cropY
    chosenW = cropW
    chosenH = cropH

    const tileCount =
      countAxisTiles(cropW, SR_TILE_SIZE, SR_TILE_OVERLAP) *
      countAxisTiles(cropH, SR_TILE_SIZE, SR_TILE_OVERLAP)
    if (
      tileCount <= viewportMaxTiles &&
      cropW * SR_SCALE <= maxViewportOutEdge &&
      cropH * SR_SCALE <= maxViewportOutEdge
    ) {
      break
    }
  }

  return {
    mode: 'viewport-crop',
    cropX: chosenX,
    cropY: chosenY,
    cropW: chosenW,
    cropH: chosenH,
    coverageNorm: {
      sx: chosenX / safeW,
      sy: chosenY / safeH,
      sw: chosenW / safeW,
      sh: chosenH / safeH,
    },
    maxTiles: viewportMaxTiles,
    maxOutDim: maxViewportOutEdge,
  }
}

/**
 * 判断目标可见裁剪矩形 `inner` 是否被已缓存的 2× 纹理覆盖区域 `outer` 完整包含（允许浮点容差 `eps`）。
 */
export function isSrcRectCovered(
  inner: NormalizedUvRect,
  outer: NormalizedUvRect,
  eps = 1e-4,
): boolean {
  const safeEps = Math.max(0, toFiniteNumber(eps, 1e-4))
  if (
    !Number.isFinite(inner.sx) ||
    !Number.isFinite(inner.sy) ||
    !Number.isFinite(inner.sw) ||
    !Number.isFinite(inner.sh) ||
    !Number.isFinite(outer.sx) ||
    !Number.isFinite(outer.sy) ||
    !Number.isFinite(outer.sw) ||
    !Number.isFinite(outer.sh)
  ) {
    return false
  }
  if (inner.sw <= 0 || inner.sh <= 0 || outer.sw <= 0 || outer.sh <= 0) {
    return false
  }
  return (
    inner.sx >= outer.sx - safeEps &&
    inner.sy >= outer.sy - safeEps &&
    inner.sx + inner.sw <= outer.sx + outer.sw + safeEps &&
    inner.sy + inner.sh <= outer.sy + outer.sh + safeEps
  )
}

/**
 * 将当前放大视口归一化矩形 `activeSrcRect` 精确投影为已缓存 2× 纹理内部（覆盖范围 `coverageNorm`）
 * 的亚像素本地 UV 矩形，供 0ms 平移 GPU 重绘直接采样。
 */
export function mapSubRectToCoverage(
  activeSrcRect: NormalizedUvRect,
  coverageNorm: NormalizedUvRect,
): NormalizedUvRect {
  const covSx = clamp(toFiniteNumber(coverageNorm.sx, 0), 0, 1)
  const covSy = clamp(toFiniteNumber(coverageNorm.sy, 0), 0, 1)
  const covSw = Math.max(1e-6, clamp(toFiniteNumber(coverageNorm.sw, 1), 0, 1 - covSx))
  const covSh = Math.max(1e-6, clamp(toFiniteNumber(coverageNorm.sh, 1), 0, 1 - covSy))

  const actSx = clamp(toFiniteNumber(activeSrcRect.sx, 0), 0, 1)
  const actSy = clamp(toFiniteNumber(activeSrcRect.sy, 0), 0, 1)
  const actSw = clamp(toFiniteNumber(activeSrcRect.sw, 1), 0, 1 - actSx)
  const actSh = clamp(toFiniteNumber(activeSrcRect.sh, 1), 0, 1 - actSy)

  const localSx = clamp((actSx - covSx) / covSw, 0, 1)
  const localSy = clamp((actSy - covSy) / covSh, 0, 1)
  const localSw = clamp(actSw / covSw, 0, 1 - localSx)
  const localSh = clamp(actSh / covSh, 0, 1 - localSy)

  return {
    sx: localSx,
    sy: localSy,
    sw: localSw > 0 ? localSw : 1,
    sh: localSh > 0 ? localSh : 1,
  }
}

function computeAxisOrigins(span: number, count: number, tileSize: number): number[] {
  if (count <= 1 || span <= tileSize) {
    return [0]
  }
  const maxOrigin = span - tileSize
  const origins: number[] = []
  for (let i = 0; i < count; i++) {
    origins.push(Math.round((i * maxOrigin) / (count - 1)))
  }
  return origins
}

/**
 * 将源图裁剪区域切分为静态 `[1, 3, 256, 256]` 瓦片网格（默认 `24px` 重叠）。
 * 当多块覆盖时在 `[0, span - tileSize]` 上均匀分布瓦片起点，保证重叠区对称且末块齐边零多余填充。
 */
export function planTileGrid(
  cropW: number,
  cropH: number,
  options: TileGridOptions = {},
): SrTileGridPlan {
  const tileSize = Math.max(16, Math.floor(toFiniteNumber(options.tileSize, SR_TILE_SIZE)))
  const overlap = clamp(
    Math.floor(toFiniteNumber(options.overlap, SR_TILE_OVERLAP)),
    0,
    Math.floor(tileSize / 2) - 1,
  )
  const maxTiles = Math.max(1, Math.floor(toFiniteNumber(options.maxTiles, SR_DEFAULT_MAX_TILES)))
  const scale = Math.max(1, Math.floor(toFiniteNumber(options.scale, SR_SCALE)))
  const rawMaxOutDim = toFiniteNumber(options.maxOutDim, 0)
  const maxOutDim = rawMaxOutDim > 0 ? Math.floor(rawMaxOutDim) : Number.POSITIVE_INFINITY

  const safeW = Math.max(1, Math.floor(toFiniteNumber(cropW, 1)))
  const safeH = Math.max(1, Math.floor(toFiniteNumber(cropH, 1)))

  const fitsBudget = (w: number, h: number) =>
    countAxisTiles(w, tileSize, overlap) * countAxisTiles(h, tileSize, overlap) <= maxTiles &&
    w * scale <= maxOutDim &&
    h * scale <= maxOutDim

  let procW = safeW
  let procH = safeH
  let cols = countAxisTiles(procW, tileSize, overlap)
  let rows = countAxisTiles(procH, tileSize, overlap)

  if (!fitsBudget(procW, procH)) {
    // 尝试温和等比收敛至瓦片与输出单边预算内（步进 1%，覆盖下界 0.75）；若需缩到 0.75× 以下则直接跳过 3A
    const minStep = Math.round(SR_MIN_PRE_SCALE * 100)
    let fitScale = 0
    for (let step = 99; step >= minStep; step -= 1) {
      const s = step / 100
      const w = Math.max(1, Math.floor(safeW * s))
      const h = Math.max(1, Math.floor(safeH * s))
      if (fitsBudget(w, h)) {
        fitScale = s
        procW = w
        procH = h
        cols = countAxisTiles(w, tileSize, overlap)
        rows = countAxisTiles(h, tileSize, overlap)
        break
      }
    }
    if (fitScale < SR_MIN_PRE_SCALE) {
      return {
        cols,
        rows,
        procW: safeW,
        procH: safeH,
        outW: safeW * scale,
        outH: safeH * scale,
        tooLarge: true,
        tiles: [],
      }
    }
  }

  const xOrigins = computeAxisOrigins(procW, cols, tileSize)
  const yOrigins = computeAxisOrigins(procH, rows, tileSize)
  const tiles: SrTileSpec[] = []

  for (let row = 0; row < rows; row++) {
    const y = yOrigins[row]!
    const validH = Math.min(tileSize, procH - y)
    for (let col = 0; col < cols; col++) {
      const x = xOrigins[col]!
      const validW = Math.min(tileSize, procW - x)
      tiles.push({
        col,
        row,
        x,
        y,
        validW,
        validH,
        hasLeftNeighbor: col > 0,
        hasRightNeighbor: col < cols - 1,
        hasTopNeighbor: row > 0,
        hasBottomNeighbor: row < rows - 1,
      })
    }
  }

  return {
    cols,
    rows,
    procW,
    procH,
    outW: procW * scale,
    outH: procH * scale,
    tooLarge: false,
    tiles,
  }
}

/**
 * 在整幅裁剪区级别判定是否为纯黑白灰阶漫画：
 * 1. 使用三通道完整跨度 `max(r,g,b) - min(r,g,b)`（覆盖 `|r-b|`），拦截含暖黄/复古底色或任意彩色像素的页面；
 * 2. 结合全局平均有符号色偏阈值（`<= 1.5`），区分零均值 JPEG 轻微色度噪点与一致的暖色调纸张；
 * 3. 整幅裁剪区共享同一判定结果，杜绝彩色页中白底对白框瓦片与邻接彩图瓦片之间出现色度接缝。
 */
export function isCropGrayscale(rgba: Uint8ClampedArray, width: number, height: number): boolean {
  const pixelCount = Math.min(Math.floor(rgba.length / 4), Math.max(0, width * height))
  if (pixelCount <= 0) return false

  const end = pixelCount * 4
  let sumRG = 0
  let sumRB = 0
  let sumGB = 0

  for (let idx = 0; idx < end; idx += 4) {
    const r = rgba[idx]!
    const g = rgba[idx + 1]!
    const b = rgba[idx + 2]!
    // 纯黑白漫画 >90% 像素满足 r === g === b，单分支快速跳过跨度与色偏累加
    if (r === g && g === b) continue

    const maxC = r >= g ? (r >= b ? r : b) : g >= b ? g : b
    const minC = r <= g ? (r <= b ? r : b) : g <= b ? g : b
    if (maxC - minC > GRAYSCALE_PIXEL_SPREAD_TOLERANCE) {
      return false
    }

    sumRG += r - g
    sumRB += r - b
    sumGB += g - b
  }

  const maxAbsMeanBias = Math.max(Math.abs(sumRG), Math.abs(sumRB), Math.abs(sumGB)) / pixelCount
  return maxAbsMeanBias <= GRAYSCALE_MEAN_BIAS_TOLERANCE
}

/** 可写类数组视图（兼容原生 `Float16Array`、`Float32Array` 与 `Uint16Array`） */
export type WritableNumericArray = ArrayLike<number> & { [index: number]: number }

/**
 * 从 RGBA 图像缓冲区提取单块静态 `[1, 3, tileSize, tileSize]` NCHW 归一化 `[0, 1]` 瓦片。
 * 对窄于 `tileSize` 的局部严格使用边界复制填充（Edge-Replicate），避免白色漫画纸面边缘产生黑晕。
 * 可选传入 `reusableBuffer` 跨瓦片复用单一类型化数组，避免多块推理产生几十 MB 瞬时 GC 分配。
 */
export function extractTileToNchw(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  tile: SrTileSpec,
  dtype: SrTensorDtype,
  tileSize = SR_TILE_SIZE,
  reusableBuffer?: Float32Array | Uint16Array | WritableNumericArray,
): Float32Array | Uint16Array | WritableNumericArray {
  const planeSize = tileSize * tileSize
  const planeSize2 = planeSize * 2
  const totalLen = planeSize * 3
  const maxX = Math.max(0, imgW - 1)
  const maxY = Math.max(0, imgH - 1)
  const validMaxX = Math.min(maxX, tile.x + tile.validW - 1)
  const validMaxY = Math.min(maxY, tile.y + tile.validH - 1)

  const nativeF16 = dtype === 'float16' ? getNativeFloat16ArrayCtor() : null
  const useFloat32 = dtype === 'float32'
  const useNativeF16 = dtype === 'float16' && nativeF16 !== null

  const inv255 = 1 / 255
  const noPad =
    tile.validW >= tileSize &&
    tile.validH >= tileSize &&
    tile.x >= 0 &&
    tile.y >= 0 &&
    tile.x + tileSize <= imgW &&
    tile.y + tileSize <= imgH &&
    ((tile.y + tileSize - 1) * imgW + tile.x + tileSize) * 4 <= rgba.length

  if (useFloat32 || useNativeF16) {
    let outFloat: Float32Array | WritableNumericArray
    if (useFloat32) {
      outFloat =
        reusableBuffer instanceof Float32Array && reusableBuffer.length === totalLen
          ? reusableBuffer
          : new Float32Array(totalLen)
    } else {
      outFloat =
        reusableBuffer instanceof nativeF16! && reusableBuffer.length === totalLen
          ? reusableBuffer
          : new nativeF16!(totalLen)
    }

    if (noPad) {
      for (let ty = 0; ty < tileSize; ty++) {
        let rgbaIdx = ((tile.y + ty) * imgW + tile.x) * 4
        let dstIdx = ty * tileSize
        const rowEnd = dstIdx + tileSize
        for (; dstIdx < rowEnd; dstIdx++, rgbaIdx += 4) {
          outFloat[dstIdx] = rgba[rgbaIdx]! * inv255
          outFloat[planeSize + dstIdx] = rgba[rgbaIdx + 1]! * inv255
          outFloat[planeSize2 + dstIdx] = rgba[rgbaIdx + 2]! * inv255
        }
      }
    } else {
      for (let ty = 0; ty < tileSize; ty++) {
        const rawY = tile.y + ty
        const sy = rawY < 0 ? 0 : rawY > validMaxY ? validMaxY : rawY
        const srcRowOffset = sy * imgW
        const dstRowOffset = ty * tileSize
        for (let tx = 0; tx < tileSize; tx++) {
          const rawX = tile.x + tx
          const sx = rawX < 0 ? 0 : rawX > validMaxX ? validMaxX : rawX
          const rgbaIdx = (srcRowOffset + sx) * 4
          const dstIdx = dstRowOffset + tx
          outFloat[dstIdx] = (rgba[rgbaIdx] ?? 0) * inv255
          outFloat[planeSize + dstIdx] = (rgba[rgbaIdx + 1] ?? 0) * inv255
          outFloat[planeSize2 + dstIdx] = (rgba[rgbaIdx + 2] ?? 0) * inv255
        }
      }
    }
    return outFloat
  }

  const outU16 =
    reusableBuffer instanceof Uint16Array && reusableBuffer.length === totalLen
      ? reusableBuffer
      : new Uint16Array(totalLen)

  for (let ty = 0; ty < tileSize; ty++) {
    const rawY = tile.y + ty
    const sy = rawY < 0 ? 0 : rawY > validMaxY ? validMaxY : rawY
    const srcRowOffset = sy * imgW
    const dstRowOffset = ty * tileSize
    for (let tx = 0; tx < tileSize; tx++) {
      const rawX = tile.x + tx
      const sx = rawX < 0 ? 0 : rawX > validMaxX ? validMaxX : rawX
      const rgbaIdx = (srcRowOffset + sx) * 4
      const dstIdx = dstRowOffset + tx
      outU16[dstIdx] = float32ToFloat16Bits((rgba[rgbaIdx] ?? 0) * inv255)
      outU16[planeSize + dstIdx] = float32ToFloat16Bits((rgba[rgbaIdx + 1] ?? 0) * inv255)
      outU16[planeSize2 + dstIdx] = float32ToFloat16Bits((rgba[rgbaIdx + 2] ?? 0) * inv255)
    }
  }
  return outU16
}

/**
 * 计算 $C^1$ 升余弦羽化权重，确保相邻瓦片边界权重平滑过渡至 0、消除卷积接缝。
 */
function computeFeatherWeight1D(
  pos: number,
  validLen: number,
  fadePx: number,
  hasStartNeighbor: boolean,
  hasEndNeighbor: boolean,
): number {
  if (fadePx <= 0) return 1
  let w = 1
  if (hasStartNeighbor && pos < fadePx) {
    w = Math.min(w, 0.5 - 0.5 * Math.cos((Math.PI * (pos + 0.5)) / fadePx))
  }
  const distFromEnd = validLen - 1 - pos
  if (hasEndNeighbor && distFromEnd < fadePx) {
    w = Math.min(w, 0.5 - 0.5 * Math.cos((Math.PI * (distFromEnd + 0.5)) / fadePx))
  }
  return Math.max(w, 1e-4)
}

/** 单块瓦片输出写入选项 */
export interface AccumulateTileOptions {
  scale?: number
  overlap?: number
  outputTileSize?: number
  /** 输出张量是否为未解码的 IEEE-754 uint16 位模式（仅当无原生 Float16Array 时为 true） */
  isRawUint16Float16?: boolean
  /** 若输入瓦片为纯黑白漫画，将输出投影到 BT.601 亮度消除彩边色偏 */
  forceGrayscale?: boolean
}

// 模块级可复用 X 轴升余弦羽化表，避免 70 块整页推理逐瓦片分配 Float32Array
let scratchWxTable = new Float32Array(SR_OUTPUT_TILE_SIZE)

/**
 * 将单块 2× 模型输出 `[1, 3, 512, 512]` 经升余弦羽化累加到整幅输出缓冲区。
 * 若检出任意 `NaN` / `Inf` 返回 `false`，由 Worker 立即中止并回退至 Stage 1 RCAS。
 */
export function accumulateTileOutput(
  outputData: ArrayLike<number>,
  tile: SrTileSpec,
  outW: number,
  outH: number,
  accRgb: Float32Array,
  accWeight: Float32Array,
  options: AccumulateTileOptions = {},
): boolean {
  const scale = options.scale ?? SR_SCALE
  const overlap = options.overlap ?? SR_TILE_OVERLAP
  const outTileSize = options.outputTileSize ?? SR_OUTPUT_TILE_SIZE
  const isRawU16 = Boolean(options.isRawUint16Float16)
  const forceGray = Boolean(options.forceGrayscale)

  const planeSize = outTileSize * outTileSize
  const planeSize2 = planeSize * 2
  const validOutW = Math.min(outTileSize, tile.validW * scale, outW - tile.x * scale)
  const validOutH = Math.min(outTileSize, tile.validH * scale, outH - tile.y * scale)
  if (validOutW <= 0 || validOutH <= 0) return true

  // 当调用方为纯黑白漫画分配单通道累加缓冲（长度等于 outW * outH）时，直接写入亮度通道以节省 2/3 CPU 内存
  const isMonoAcc = forceGray && accRgb.length === outW * outH

  const fadePx = overlap * scale
  const dstBaseX = tile.x * scale
  const dstBaseY = tile.y * scale

  // 预计算一维 X 升余弦权重向量（复用模块级缓冲），避免内层循环重复调用 Math.cos
  if (scratchWxTable.length < validOutW) {
    scratchWxTable = new Float32Array(validOutW)
  }
  const wxTable = scratchWxTable
  for (let ox = 0; ox < validOutW; ox++) {
    wxTable[ox] = computeFeatherWeight1D(
      ox,
      validOutW,
      fadePx,
      tile.hasLeftNeighbor,
      tile.hasRightNeighbor,
    )
  }

  // 主热路径（Chromium 139+ / Safari 27.3+ 原生 Float16Array 或 Float32Array）：
  // 生产路径中纯黑白页走 isMonoAcc 单通道累加、彩色页走 !forceGray 三通道累加，消除 1800 万像素级内层循环分支
  const hasFullOutput = outputData.length >= planeSize * 3
  if (!isRawU16 && hasFullOutput && (isMonoAcc || !forceGray)) {
    if (isMonoAcc) {
      for (let oy = 0; oy < validOutH; oy++) {
        const wy = computeFeatherWeight1D(
          oy,
          validOutH,
          fadePx,
          tile.hasTopNeighbor,
          tile.hasBottomNeighbor,
        )
        const srcRow = oy * outTileSize
        const dstRow = (dstBaseY + oy) * outW + dstBaseX
        for (let ox = 0; ox < validOutW; ox++) {
          const srcIdx = srcRow + ox
          let r = outputData[srcIdx]!
          let g = outputData[planeSize + srcIdx]!
          let b = outputData[planeSize2 + srcIdx]!
          if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
            return false
          }
          r = r < 0 ? 0 : r > 1 ? 1 : r
          g = g < 0 ? 0 : g > 1 ? 1 : g
          b = b < 0 ? 0 : b > 1 ? 1 : b
          const y = 0.299 * r + 0.587 * g + 0.114 * b
          const w = wxTable[ox]! * wy
          const dstPix = dstRow + ox
          accRgb[dstPix] = accRgb[dstPix]! + y * w
          accWeight[dstPix] = accWeight[dstPix]! + w
        }
      }
      return true
    }

    for (let oy = 0; oy < validOutH; oy++) {
      const wy = computeFeatherWeight1D(
        oy,
        validOutH,
        fadePx,
        tile.hasTopNeighbor,
        tile.hasBottomNeighbor,
      )
      const srcRow = oy * outTileSize
      const dstRow = (dstBaseY + oy) * outW + dstBaseX
      for (let ox = 0; ox < validOutW; ox++) {
        const srcIdx = srcRow + ox
        let r = outputData[srcIdx]!
        let g = outputData[planeSize + srcIdx]!
        let b = outputData[planeSize2 + srcIdx]!
        if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
          return false
        }
        r = r < 0 ? 0 : r > 1 ? 1 : r
        g = g < 0 ? 0 : g > 1 ? 1 : g
        b = b < 0 ? 0 : b > 1 ? 1 : b
        const w = wxTable[ox]! * wy
        const dstPix = dstRow + ox
        const rgbIdx = dstPix * 3
        accRgb[rgbIdx] = accRgb[rgbIdx]! + r * w
        accRgb[rgbIdx + 1] = accRgb[rgbIdx + 1]! + g * w
        accRgb[rgbIdx + 2] = accRgb[rgbIdx + 2]! + b * w
        accWeight[dstPix] = accWeight[dstPix]! + w
      }
    }
    return true
  }

  // 回退路径：无原生 Float16Array（raw Uint16 IEEE-754 位模式）或截断测试张量
  for (let oy = 0; oy < validOutH; oy++) {
    const wy = computeFeatherWeight1D(
      oy,
      validOutH,
      fadePx,
      tile.hasTopNeighbor,
      tile.hasBottomNeighbor,
    )
    const srcRow = oy * outTileSize
    const dstRow = (dstBaseY + oy) * outW + dstBaseX

    for (let ox = 0; ox < validOutW; ox++) {
      const srcIdx = srcRow + ox
      const rawR = outputData[srcIdx] ?? 0
      const rawG = outputData[planeSize + srcIdx] ?? 0
      const rawB = outputData[planeSize2 + srcIdx] ?? 0

      let r = isRawU16 ? float16BitsToFloat32(rawR) : rawR
      let g = isRawU16 ? float16BitsToFloat32(rawG) : rawG
      let b = isRawU16 ? float16BitsToFloat32(rawB) : rawB

      if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
        return false
      }

      r = r < 0 ? 0 : r > 1 ? 1 : r
      g = g < 0 ? 0 : g > 1 ? 1 : g
      b = b < 0 ? 0 : b > 1 ? 1 : b

      if (forceGray) {
        const y = 0.299 * r + 0.587 * g + 0.114 * b
        r = y
        g = y
        b = y
      }

      const w = wxTable[ox]! * wy
      const dstPix = dstRow + ox
      if (isMonoAcc) {
        accRgb[dstPix] = accRgb[dstPix]! + r * w
      } else {
        const rgbIdx = dstPix * 3
        accRgb[rgbIdx] = accRgb[rgbIdx]! + r * w
        accRgb[rgbIdx + 1] = accRgb[rgbIdx + 1]! + g * w
        accRgb[rgbIdx + 2] = accRgb[rgbIdx + 2]! + b * w
      }
      accWeight[dstPix] = accWeight[dstPix]! + w
    }
  }

  return true
}

/**
 * 将羽化累加缓冲区归一化为不透明 8-bit RGBA 像素数组，供 `ImageData` / `OffscreenCanvas` 生成零拷贝 `ImageBitmap`。
 */
export function finalizeStitchedRgba(
  accRgb: Float32Array,
  accWeight: Float32Array,
  outW: number,
  outH: number,
): Uint8ClampedArray<ArrayBuffer> {
  const pixelCount = outW * outH
  const isMonoAcc = accRgb.length === pixelCount
  const rgba = new Uint8ClampedArray(new ArrayBuffer(pixelCount * 4))

  if (isMonoAcc) {
    for (let i = 0, outIdx = 0; i < pixelCount; i++, outIdx += 4) {
      const w = accWeight[i] ?? 0
      const v = w === 1 ? accRgb[i]! * 255 : w > 1e-6 ? (accRgb[i]! * 255) / w : 0
      const gray = v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0
      rgba[outIdx] = gray
      rgba[outIdx + 1] = gray
      rgba[outIdx + 2] = gray
      rgba[outIdx + 3] = 255
    }
  } else {
    for (let i = 0, rgbIdx = 0, outIdx = 0; i < pixelCount; i++, rgbIdx += 3, outIdx += 4) {
      const w = accWeight[i] ?? 0
      const invW = w === 1 ? 255 : w > 1e-6 ? 255 / w : 0
      const r = accRgb[rgbIdx]! * invW
      const g = accRgb[rgbIdx + 1]! * invW
      const b = accRgb[rgbIdx + 2]! * invW
      rgba[outIdx] = r <= 0 ? 0 : r >= 255 ? 255 : (r + 0.5) | 0
      rgba[outIdx + 1] = g <= 0 ? 0 : g >= 255 ? 255 : (g + 0.5) | 0
      rgba[outIdx + 2] = b <= 0 ? 0 : b >= 255 ? 255 : (b + 0.5) | 0
      rgba[outIdx + 3] = 255
    }
  }

  return rgba
}
