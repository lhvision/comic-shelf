/**
 * @file rcasReference.ts
 * @description 与 `RCAS_WGSL_SHADER` / `RCAS_GLSL_FRAG_SHADER` 数学逐项等价的 CPU 单像素参考求值函数。
 * 仅供单测量化验证单调对比度增强、零白晕防振铃与孤立半调网点保护，不打入生产产物。
 */

import { clamp } from '@/utils/math'
import { FSR_RCAS_LIMIT, RCAS_SHARPNESS_PRESETS, type RcasClarityLevel } from '@/utils/rcasShaders'

/** RGB 归一化三通道像素值（每通道取值 `[0, 1]`） */
export type RgbSample = readonly [number, number, number]

/** 清晰度像素参考求解入参（与 WGSL / GLSL ES 3.00 片段着色器数学逐项等价） */
export interface RcasPixelEvalInput {
  /** 中心双线性采样值 */
  e: RgbSample
  /** 上方 1 源纹素采样值 */
  b: RgbSample
  /** 左侧 1 源纹素采样值 */
  d: RgbSample
  /** 右侧 1 源纹素采样值 */
  f: RgbSample
  /** 下方 1 源纹素采样值 */
  h: RgbSample
  /** 可选 Catmull-Rom 5-tap 立方重建值（缺省回退至 `e`） */
  cubic?: RgbSample
  /** 清晰度档位 */
  level: RcasClarityLevel
  /** 放大比例权重（`[0, 1]`，缺省 `1`） */
  magWeight?: number
  /** 细笔画暗部恢复上限（缺省 `FSR_RCAS_LIMIT`） */
  limit?: number
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

/**
 * 与 WGSL / GLSL ES 3.00 着色器数学逐项等价的 CPU 单像素清晰度求值函数。
 */
export function evaluateRcasPixel(input: RcasPixelEvalInput): [number, number, number] {
  const sharpness = RCAS_SHARPNESS_PRESETS[input.level]
  if (sharpness <= 0) {
    return [clamp(input.e[0], 0, 1), clamp(input.e[1], 0, 1), clamp(input.e[2], 0, 1)]
  }

  const limit = input.limit ?? FSR_RCAS_LIMIT
  const magWeight = clamp(input.magWeight ?? 1, 0, 1)
  const rawCubic = input.cubic ?? input.e
  const cubicBlend = clamp(sharpness * 1.15, 0, 1) * magWeight

  const mn5: [number, number, number] = [0, 0, 0]
  const mx5: [number, number, number] = [0, 0, 0]
  const base: [number, number, number] = [0, 0, 0]

  for (let c = 0; c < 3; c++) {
    const ev = input.e[c]!
    const bv = input.b[c]!
    const dv = input.d[c]!
    const fv = input.f[c]!
    const hv = input.h[c]!
    const lo = Math.min(bv, dv, fv, hv, ev)
    const hi = Math.max(bv, dv, fv, hv, ev)
    mn5[c] = lo
    mx5[c] = hi
    const clampedCubic = clamp(rawCubic[c]!, lo, hi)
    base[c] = ev + (clampedCubic - ev) * cubicBlend
  }

  const luma = (rgb: RgbSample | [number, number, number]) =>
    rgb[0] * 0.25 + rgb[1] * 0.5 + rgb[2] * 0.25
  const bL = luma(input.b)
  const dL = luma(input.d)
  const eL = luma(base)
  const fL = luma(input.f)
  const hL = luma(input.h)

  const minL = Math.min(bL, dL, fL, hL, eL)
  const maxL = Math.max(bL, dL, fL, hL, eL)
  const contrast = maxL - minL

  const noiseGate = smoothstep01(0.025, 0.09, contrast)
  const minNeighborDiff = Math.min(
    Math.abs(bL - eL),
    Math.abs(hL - eL),
    Math.abs(dL - eL),
    Math.abs(fL - eL),
  )
  const isolatedRatio = clamp(minNeighborDiff / Math.max(contrast, 1e-5), 0, 1)
  const dotGuard = 1 - 0.55 * isolatedRatio
  const gain = sharpness * 2.15 * noiseGate * dotGuard

  const valley = Math.max(0, Math.max(Math.min(bL, hL) - eL, Math.min(dL, fL) - eL))
  const strokeLineWeight = 1 - isolatedRatio
  const darkRecovery = Math.min(limit, valley * sharpness * 0.26) * noiseGate * strokeLineWeight

  const out: [number, number, number] = [0, 0, 0]
  for (let c = 0; c < 3; c++) {
    const avg4 = 0.25 * (input.b[c]! + input.d[c]! + input.f[c]! + input.h[c]!)
    const sharpened = base[c]! + (base[c]! - avg4) * gain
    const loBound = Math.max(0, mn5[c]! - darkRecovery)
    const hiBound = mx5[c]!
    out[c] = clamp(clamp(sharpened, loBound, hiBound), 0, 1)
  }

  return out
}
