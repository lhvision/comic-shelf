/**
 * @file canvasBackingGuard.ts
 * @description 画布物理像素尺寸钳制、UV 归一化、源图上传区域规划与 iOS Safari 16.7 MP 静默白屏探测记忆工具。
 *
 * 核心工程护栏（ADR 0042）：
 * 1. **视口硬钳制与 16.7 MP 红线**：物理像素严格约束于 `min(viewportPx * dpr, maxTextureDimension2D, 4096)`
 *    且总面积严格 `< 16,777,216`（WebKit 静默绘白硬阈值）；
 * 2. **静默白屏自愈记忆**：仅在像素面积突破历史已验证水位时做 1×1 角像素非透明探测，检出静默白屏即减半上限并记忆；
 * 3. **超大条漫局部上传与等比下采样**：避免整张高图超出 `maxTextureDimension2D` 触发截断或 OOM；
 * 4. **缩容迟滞（Hysteresis）**：扩容即时生效、纯缩容延迟 1000ms 再回收，避免窗口/手势抖动反复重分配显存。
 */

import { clamp, toFiniteNumber } from '@/utils/math'

/** 归一化 [0..1] 源图可见裁剪矩形 */
export interface NormalizedUvRect {
  sx: number
  sy: number
  sw: number
  sh: number
}

/** 单边物理像素安全硬上限（规避低端 GPU 与移动端纹理峰值） */
export const MAX_CANVAS_DIMENSION = 4096

/** WebKit / iOS Safari 画布总像素静默绘白硬阈值（16.7 MP = 4096 × 4096） */
export const IOS_SAFE_MAX_CANVAS_PIXELS = 16_777_216

/** 默认安全像素面积上限（严格低于 16,777,216，留足 WebKit 合成安全余量） */
export const SAFE_MAX_CANVAS_AREA_PX = 16_000_000

/** 静默白屏自愈下调后的最低兜底面积（512 × 512） */
const MIN_FALLBACK_CANVAS_AREA_PX = 262_144

/** 画布 backing buffer 缩容迟滞窗口（毫秒） */
export const BACKING_SHRINK_HYSTERESIS_MS = 1000

/** 画布物理像素尺寸钳制入参 */
export interface CanvasClampOptions {
  /** 画布覆层逻辑宽度（CSS px） */
  cssWidth: number
  /** 画布覆层逻辑高度（CSS px） */
  cssHeight: number
  /** 设备像素比（缺省取 window.devicePixelRatio || 1） */
  dpr?: number
  /** 可选由 ResizeObserver `device-pixel-content-box` 直测的物理宽度 */
  devicePixelWidth?: number
  /** 可选由 ResizeObserver `device-pixel-content-box` 直测的物理高度 */
  devicePixelHeight?: number
  /** 可见视口宽度（CSS px），用于将物理缓冲钳制在可见视口内 */
  viewportWidth?: number
  /** 可见视口高度（CSS px），用于将物理缓冲钳制在可见视口内 */
  viewportHeight?: number
  /** GPU 硬件 `maxTextureDimension2D` 限制（缺省 4096） */
  maxTextureDimension2D?: number
  /** 可选覆写最大总像素面积上限（默认采用运行时记忆上限） */
  maxPixelArea?: number
}

/** 钳制后的安全物理像素尺寸 */
export interface ClampedBackingSize {
  width: number
  height: number
  clamped: boolean
}

/** 源图纹理上传区域与本地 UV 映射结果 */
export interface SourceUploadRegion {
  cropX: number
  cropY: number
  srcCropW: number
  srcCropH: number
  uploadW: number
  uploadH: number
  localUvRect: NormalizedUvRect
  isFullImage: boolean
  needsDownscale: boolean
}

// 运行时静默白屏探测记忆：记录已验证通过的最大面积与触发静默白屏后收敛的安全上限
let memoizedMaxCanvasPixels = SAFE_MAX_CANVAS_AREA_PX
let verifiedNonBlankAreaPx = 0

/**
 * 读取当前会话记忆的安全画布总像素面积上限（始终严格小于 16,777,216）。
 */
export function getRuntimeMaxCanvasPixels(): number {
  return Math.min(memoizedMaxCanvasPixels, IOS_SAFE_MAX_CANVAS_PIXELS - 1)
}

/**
 * 读取当前会话已通过角像素非白屏验证的最大物理面积（单位：px²）。
 */
export function getVerifiedNonBlankAreaPx(): number {
  return verifiedNonBlankAreaPx
}

/**
 * 更新当前会话已通过角像素非白屏验证的最大物理面积水位。
 */
export function markVerifiedNonBlankAreaPx(areaPx: number): void {
  const safeArea = Math.floor(toFiniteNumber(areaPx, 0))
  if (safeArea > verifiedNonBlankAreaPx) {
    verifiedNonBlankAreaPx = safeArea
  }
}

/**
 * 在角像素探测发现静默白屏时调用，将安全像素面积上限减半并记忆，避免后续帧反复触雷。
 *
 * @param failedAreaPx 发生静默白屏时的物理像素面积（width × height）
 * @returns 更新后的安全面积上限
 */
export function recordCanvasSilentBlank(failedAreaPx: number): number {
  const safeFailed = Math.max(
    MIN_FALLBACK_CANVAS_AREA_PX,
    Math.floor(toFiniteNumber(failedAreaPx, 0)),
  )
  const lowered = Math.max(MIN_FALLBACK_CANVAS_AREA_PX, Math.floor(safeFailed * 0.5))
  memoizedMaxCanvasPixels = Math.min(memoizedMaxCanvasPixels, lowered)
  if (verifiedNonBlankAreaPx >= memoizedMaxCanvasPixels) {
    verifiedNonBlankAreaPx = 0
  }
  return getRuntimeMaxCanvasPixels()
}

/**
 * 重置静默白屏探测记忆（主要供单测隔离用例状态使用）。
 */
export function resetCanvasBlankProbeMemo(): void {
  memoizedMaxCanvasPixels = SAFE_MAX_CANVAS_AREA_PX
  verifiedNonBlankAreaPx = 0
}

/**
 * 归一化 `[0..1]` UV 矩形，保证 `sw > 0`、`sh > 0` 且 `sx + sw <= 1`、`sy + sh <= 1`。
 * 非法、缺失或空宽高输入统一回落至全图 `{ sx: 0, sy: 0, sw: 1, sh: 1 }`。
 */
export function normalizeUvRect(rect?: NormalizedUvRect | null): NormalizedUvRect {
  if (!rect) return { sx: 0, sy: 0, sw: 1, sh: 1 }
  const sx = clamp(toFiniteNumber(rect.sx, 0), 0, 1)
  const sy = clamp(toFiniteNumber(rect.sy, 0), 0, 1)
  const sw = clamp(toFiniteNumber(rect.sw, 1), 0, 1 - sx)
  const sh = clamp(toFiniteNumber(rect.sh, 1), 0, 1 - sy)
  if (sw <= 0 || sh <= 0) {
    return { sx: 0, sy: 0, sw: 1, sh: 1 }
  }
  return { sx, sy, sw, sh }
}

/**
 * 计算严格安全的 `<canvas>` 物理像素尺寸：
 * 1. 优先采用 `ResizeObserver` `device-pixel-content-box` 测量值，缺省按 `cssSize * dpr` 计算；
 * 2. 约束至可见视口物理尺寸 `viewportPx * dpr`；
 * 3. 单边不超过 `min(maxTextureDimension2D, 4096)`；
 * 4. 总面积严格小于 `16,777,216`（及运行时静默白屏记忆上限）。
 */
export function clampCanvasBackingSize(options: CanvasClampOptions): ClampedBackingSize {
  const fallbackDpr =
    typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? window.devicePixelRatio
      : 1
  const dpr = Math.max(1, toFiniteNumber(options.dpr, fallbackDpr))

  const rawCssW = Math.max(0, toFiniteNumber(options.cssWidth, 0))
  const rawCssH = Math.max(0, toFiniteNumber(options.cssHeight, 0))
  const hasDevicePx =
    toFiniteNumber(options.devicePixelWidth, 0) > 0 &&
    toFiniteNumber(options.devicePixelHeight, 0) > 0

  let width = hasDevicePx ? toFiniteNumber(options.devicePixelWidth, 0) : rawCssW * dpr
  let height = hasDevicePx ? toFiniteNumber(options.devicePixelHeight, 0) : rawCssH * dpr

  if (width <= 0 || height <= 0) {
    return { width: 1, height: 1, clamped: true }
  }

  let clamped = false

  // 1. 可见视口物理像素钳制（防止长条漫按全页尺寸分配巨型 backing buffer）
  const vpW = toFiniteNumber(options.viewportWidth, 0)
  const vpH = toFiniteNumber(options.viewportHeight, 0)
  const vpMaxW = vpW > 0 ? Math.max(1, vpW * dpr) : Number.POSITIVE_INFINITY
  const vpMaxH = vpH > 0 ? Math.max(1, vpH * dpr) : Number.POSITIVE_INFINITY
  if (width > vpMaxW || height > vpMaxH) {
    const vpScale = Math.min(vpMaxW / width, vpMaxH / height)
    width *= vpScale
    height *= vpScale
    clamped = true
  }

  // 2. 单边上限：min(maxTextureDimension2D, 4096)
  const hwMaxDim = toFiniteNumber(options.maxTextureDimension2D, MAX_CANVAS_DIMENSION)
  const edgeCap = Math.max(
    1,
    Math.floor(Math.min(hwMaxDim > 0 ? hwMaxDim : MAX_CANVAS_DIMENSION, MAX_CANVAS_DIMENSION)),
  )
  if (width > edgeCap || height > edgeCap) {
    const edgeScale = Math.min(edgeCap / width, edgeCap / height)
    width *= edgeScale
    height *= edgeScale
    clamped = true
  }

  // 3. 总像素面积上限：严格 < 16,777,216（并受运行时白屏记忆上限收敛）
  const requestedAreaCap = toFiniteNumber(options.maxPixelArea, getRuntimeMaxCanvasPixels())
  const areaCap = Math.max(
    1,
    Math.min(
      requestedAreaCap > 0 ? requestedAreaCap : getRuntimeMaxCanvasPixels(),
      IOS_SAFE_MAX_CANVAS_PIXELS - 1,
    ),
  )

  if (width * height > areaCap) {
    const areaScale = Math.sqrt(areaCap / (width * height))
    width *= areaScale
    height *= areaScale
    clamped = true
  }

  let finalW = Math.max(1, Math.min(edgeCap, Math.floor(width)))
  let finalH = Math.max(1, Math.min(edgeCap, Math.floor(height)))

  // 防整数取整边界溢出
  while (finalW * finalH >= IOS_SAFE_MAX_CANVAS_PIXELS || finalW * finalH > areaCap) {
    if (finalW >= finalH && finalW > 1) {
      finalW -= 1
    } else if (finalH > 1) {
      finalH -= 1
    } else {
      break
    }
    clamped = true
  }

  return { width: finalW, height: finalH, clamped }
}

const webgl2ProbePixel = new Uint8Array(4)

/**
 * 探测 WebGL2 帧缓冲角像素是否非静默全透明（RCAS 输出恒定 alpha = 255）。
 * 仅在像素面积突破历史已验证水位时读取 1×1 像素，零高频停顿。
 */
export function probeWebGL2CornerNonBlank(gl: WebGL2RenderingContext): boolean {
  if (typeof gl.readPixels !== 'function') return true
  try {
    webgl2ProbePixel.fill(0)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, webgl2ProbePixel)
    return (webgl2ProbePixel[3] ?? 0) > 0
  } catch {
    return true
  }
}

/**
 * 根据源图自然尺寸、归一化可见裁剪矩形与硬件纹理边长上限，计算上传区域与本地 UV 映射。
 * 当超大源图（如高度突破 `maxTextureDimension2D` 的长条漫）的可见裁剪区自身也超过上限时，
 * 保持源裁剪尺寸 `srcCropW × srcCropH` 与目标上传纹理尺寸 `uploadW × uploadH` 分离，
 * 通过等比下采样避免局部截断或拉伸错位。
 */
export function computeSourceUploadRegion(
  imgW: number,
  imgH: number,
  uvRect: NormalizedUvRect,
  maxTexDim: number,
): SourceUploadRegion {
  const safeMax = Math.max(64, Math.floor(toFiniteNumber(maxTexDim, MAX_CANVAS_DIMENSION)))
  const fitsFull = imgW <= safeMax && imgH <= safeMax && imgW * imgH <= IOS_SAFE_MAX_CANVAS_PIXELS
  if (fitsFull) {
    return {
      cropX: 0,
      cropY: 0,
      srcCropW: imgW,
      srcCropH: imgH,
      uploadW: imgW,
      uploadH: imgH,
      localUvRect: uvRect,
      isFullImage: true,
      needsDownscale: false,
    }
  }

  // 超大条漫（如高度 > maxTextureDimension2D）：仅按可见裁剪区 + 2px 卷积余量上传，严控 VRAM
  const pad = 2
  const rawX0 = Math.floor(uvRect.sx * imgW) - pad
  const rawY0 = Math.floor(uvRect.sy * imgH) - pad
  const rawX1 = Math.ceil((uvRect.sx + uvRect.sw) * imgW) + pad
  const rawY1 = Math.ceil((uvRect.sy + uvRect.sh) * imgH) + pad

  const cropX = clamp(rawX0, 0, Math.max(0, imgW - 1))
  const cropY = clamp(rawY0, 0, Math.max(0, imgH - 1))
  const srcCropW = clamp(rawX1 - cropX, 1, Math.max(1, imgW - cropX))
  const srcCropH = clamp(rawY1 - cropY, 1, Math.max(1, imgH - cropY))

  let uploadW = srcCropW
  let uploadH = srcCropH
  if (uploadW > safeMax || uploadH > safeMax) {
    const edgeScale = Math.min(safeMax / uploadW, safeMax / uploadH)
    uploadW = Math.max(1, Math.floor(uploadW * edgeScale))
    uploadH = Math.max(1, Math.floor(uploadH * edgeScale))
  }
  if (uploadW * uploadH > SAFE_MAX_CANVAS_AREA_PX) {
    const areaScale = Math.sqrt(SAFE_MAX_CANVAS_AREA_PX / (uploadW * uploadH))
    uploadW = Math.max(1, Math.floor(uploadW * areaScale))
    uploadH = Math.max(1, Math.floor(uploadH * areaScale))
  }

  const localSx = clamp((uvRect.sx * imgW - cropX) / srcCropW, 0, 1)
  const localSy = clamp((uvRect.sy * imgH - cropY) / srcCropH, 0, 1)
  const localSw = clamp((uvRect.sw * imgW) / srcCropW, 0, 1 - localSx)
  const localSh = clamp((uvRect.sh * imgH) / srcCropH, 0, 1 - localSy)

  return {
    cropX,
    cropY,
    srcCropW,
    srcCropH,
    uploadW,
    uploadH,
    localUvRect: {
      sx: localSx,
      sy: localSy,
      sw: localSw > 0 ? localSw : 1,
      sh: localSh > 0 ? localSh : 1,
    },
    isFullImage: false,
    needsDownscale: uploadW < srcCropW || uploadH < srcCropH,
  }
}

/**
 * 创建按 `<canvas>` 实例隔离的 backing buffer 缩容迟滞管理器。
 * 扩容立即生效；纯缩容延迟 `BACKING_SHRINK_HYSTERESIS_MS`（1000ms）后回收并回调重绘。
 */
export function createBackingHysteresisManager() {
  const shrinkTimersByCanvas = new WeakMap<HTMLCanvasElement, ReturnType<typeof setTimeout>>()

  function clear(canvas: HTMLCanvasElement) {
    const timer = shrinkTimersByCanvas.get(canvas)
    if (timer) {
      clearTimeout(timer)
      shrinkTimersByCanvas.delete(canvas)
    }
  }

  function scheduleShrink(
    canvas: HTMLCanvasElement,
    targetW: number,
    targetH: number,
    onBackingShrunk?: () => void,
  ) {
    clear(canvas)
    const safeW = Math.floor(toFiniteNumber(targetW, 0))
    const safeH = Math.floor(toFiniteNumber(targetH, 0))
    if (safeW <= 0 || safeH <= 0) return
    const timer = setTimeout(() => {
      shrinkTimersByCanvas.delete(canvas)
      if (canvas.width === 0 || canvas.height === 0) return
      if (canvas.width !== safeW || canvas.height !== safeH) {
        canvas.width = safeW
        canvas.height = safeH
        onBackingShrunk?.()
      }
    }, BACKING_SHRINK_HYSTERESIS_MS)
    shrinkTimersByCanvas.set(canvas, timer)
  }

  function apply(
    canvas: HTMLCanvasElement,
    targetW: number,
    targetH: number,
    maxTexDim: number,
    onBackingShrunk?: () => void,
  ): { width: number; height: number } {
    const safeTargetW = Math.max(1, Math.floor(toFiniteNumber(targetW, 1)))
    const safeTargetH = Math.max(1, Math.floor(toFiniteNumber(targetH, 1)))
    const curW = canvas.width
    const curH = canvas.height
    const hwDim = toFiniteNumber(maxTexDim, MAX_CANVAS_DIMENSION)
    const edgeCap = Math.max(
      1,
      Math.floor(Math.min(hwDim > 0 ? hwDim : MAX_CANVAS_DIMENSION, MAX_CANVAS_DIMENSION)),
    )
    const areaCap = getRuntimeMaxCanvasPixels()

    // 首次分配或需要扩容：立即生效
    if (curW <= 0 || curH <= 0 || safeTargetW > curW || safeTargetH > curH) {
      clear(canvas)
      let nextW = curW > 0 ? Math.max(curW, safeTargetW) : safeTargetW
      let nextH = curH > 0 ? Math.max(curH, safeTargetH) : safeTargetH

      // 若混合增减导致组合面积越过 16.7 MP 或单边上限，直接采用严格目标尺寸
      if (nextW > edgeCap || nextH > edgeCap || nextW * nextH > areaCap) {
        nextW = safeTargetW
        nextH = safeTargetH
      }

      if (canvas.width !== nextW) canvas.width = nextW
      if (canvas.height !== nextH) canvas.height = nextH

      // 若某一轴缩容而另一轴扩容，为偏大轴排队迟滞回收
      if (safeTargetW < nextW || safeTargetH < nextH) {
        scheduleShrink(canvas, safeTargetW, safeTargetH, onBackingShrunk)
      }
      return { width: nextW, height: nextH }
    }

    // 尺寸完全一致：取消残留缩容定时器
    if (safeTargetW === curW && safeTargetH === curH) {
      clear(canvas)
      return { width: curW, height: curH }
    }

    // 当前尺寸仍超出新收敛的安全面积（例如白屏回落）：必须立即缩容，不可迟滞
    if (curW > edgeCap || curH > edgeCap || curW * curH > areaCap) {
      clear(canvas)
      canvas.width = safeTargetW
      canvas.height = safeTargetH
      return { width: safeTargetW, height: safeTargetH }
    }

    // 纯缩容：沿用既有 backing buffer 渲染并延迟 1000ms 再回收显存
    scheduleShrink(canvas, safeTargetW, safeTargetH, onBackingShrunk)
    return { width: curW, height: curH }
  }

  return { apply, clear }
}
