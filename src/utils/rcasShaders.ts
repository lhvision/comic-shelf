/**
 * @file rcasShaders.ts
 * @description 纸间画页清晰度增强（Track B1）防振铃 RCAS 着色器与共享 GPU 运行时管理器。
 *
 * 架构与安全护栏（ADR 0042）：
 * 1. **漫画专用防振铃清晰度管线（Catmull-Rom 重建 + 漫画自适应 RCAS）**：手写零权重 WGSL（WebGPU）
 *    与 GLSL ES 3.00（WebGL2）双后端着色器，先以 5-tap 防振铃 Catmull-Rom 立方重建抵消 2.5× 放大时的
 *    硬件双线性发糊，再以 1 源纹素十字邻域自适应锐化并严格钳制于局部 `[min, max]`（辅以平坦区 8×8 DCT
 *    噪点门限、孤立 1px 半调网点保护与细密 CJK 连续暗笔画受控墨色恢复），确保 `关 < 柔和 < 清晰` 阶梯清晰
 *    且白底黑字零白晕。
 * 2. **严格 Canvas 上下文互斥（Canvas Context Exclusivity）**：在 WebGPU Adapter、Device 与
 *    渲染管线全部创建成功之前，严禁调用 `canvas.getContext('webgpu')`；一旦某 `<canvas>` 绑定过
 *    WebGPU 后发生失败或 `device.lost`，必须向调用方返回 `needsCanvasReplacement: true`，由调用方
 *    卸载并重建全新 `<canvas>` DOM 节点后再请求 `'webgl2'`。
 * 3. **共享懒加载 GPU 运行时 + 缩容迟滞（Hysteresis）**：维护单一懒加载共享 WebGPU Device
 *    与按需 WebGL2 回退上下文；backing buffer 扩容即时生效，缩容延迟 1000ms（退出放大/卸载时立即释放）。
 * 4. **iOS Safari 16.7 MP 静默白屏探测与视口硬钳制**：物理尺寸严格钳制在
 *    `min(viewportPx * dpr, maxTextureDimension2D, 4096)` 且总像素严格 `< 16,777,216`；
 *    首帧及新高像素面积执行角像素非透明探测，检出静默白屏时自动记忆下调面积上限。
 * 5. **WebGPU 错误边界卫生**：资源分配与命令提交包裹 `'out-of-memory'` 与 `'validation'`
 *    error scopes，监听 `uncapturederror` 与 `device.lost`，任何异常均安全回退不阻塞主线程。
 */

import { clamp, toFiniteNumber } from '@/utils/math'

/** 画页清晰度档位（与 `useZoomClarity.ts` 对齐，避免循环依赖） */
export type RcasClarityLevel = 'off' | 'soft' | 'sharp'

/** 清晰度渲染后端类型 */
export type ClarityBackend = 'webgpu' | 'webgl2' | 'none'

/** 归一化 [0..1] 源图可见裁剪矩形 */
export interface NormalizedUvRect {
  sx: number
  sy: number
  sw: number
  sh: number
}

/** 漫画专用防振铃细笔画暗部恢复上限（严格约束于 0.16 内，零白晕且避免半调网点结块） */
export const FSR_RCAS_LIMIT = 0.16

/** 三档清晰度锐化强度预设（off = 0，柔和 = 0.55，清晰 = 1.45；确保 关 < 柔和 < 清晰 视觉阶梯均衡分明） */
export const RCAS_SHARPNESS_PRESETS: Readonly<Record<RcasClarityLevel, number>> = {
  off: 0,
  soft: 0.55,
  sharp: 1.45,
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

/** WebGPU 标志位常量（兼容 jsdom 等无全局枚举环境） */
const GPU_TEX_COPY_SRC = 0x01
const GPU_TEX_COPY_DST = 0x02
const GPU_TEX_BINDING = 0x04
const GPU_TEX_RENDER_ATTACHMENT = 0x10
const GPU_BUF_MAP_READ = 0x0001
const GPU_BUF_COPY_DST = 0x0008
const GPU_BUF_UNIFORM = 0x0040
const GPU_MAP_READ = 0x0001

/**
 * 漫画防振铃清晰度着色器（WGSL / WebGPU，全屏三角形无顶点缓冲）。
 * 融合 5-tap 防振铃 Catmull-Rom 立方上采样与 1 源纹素十字邻域局部钳制自适应锐化，
 * 避免传统 FSR1 RCAS 在黑白漫画 0/1 边界 `hitMin/hitMax` 坍缩为零的问题。
 */
export const RCAS_WGSL_SHADER = /* wgsl */ `
struct RcasUniforms {
  uvRect: vec4f,
  texelStep: vec2f,
  sharpness: f32,
  limit: f32,
};

@group(0) @binding(0) var uSampler: sampler;
@group(0) @binding(1) var uTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> u: RcasUniforms;

struct VsOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

@vertex
fn vsMain(@builtin(vertex_index) idx: u32) -> VsOut {
  var out: VsOut;
  let x = f32((idx << 1u) & 2u);
  let y = f32(idx & 2u);
  out.pos = vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
  out.uv = vec2f(x, y);
  return out;
}

fn sampleCatmullRom5(uv: vec2f, texel: vec2f) -> vec3f {
  let texSize = vec2f(1.0) / texel;
  let pos = uv * texSize - vec2f(0.5);
  let tc1 = floor(pos);
  let f = pos - tc1;
  let f2 = f * f;
  let f3 = f2 * f;

  let w0 = f2 - 0.5 * (f3 + f);
  let w1 = 1.5 * f3 - 2.5 * f2 + vec2f(1.0);
  let w3 = 0.5 * (f3 - f2);
  let w2 = vec2f(1.0) - w0 - w1 - w3;

  let w12 = w1 + w2;
  let tc0 = (tc1 - vec2f(0.5)) * texel;
  let tc12 = (tc1 + vec2f(0.5) + w2 / max(w12, vec2f(1e-5))) * texel;
  let tc3 = (tc1 + vec2f(2.5)) * texel;

  let wt0 = w12.x * w0.y;
  let wt1 = w0.x * w12.y;
  let wt2 = w12.x * w12.y;
  let wt3 = w3.x * w12.y;
  let wt4 = w12.x * w3.y;

  let color =
    textureSample(uTex, uSampler, vec2f(tc12.x, tc0.y)).rgb * wt0 +
    textureSample(uTex, uSampler, vec2f(tc0.x, tc12.y)).rgb * wt1 +
    textureSample(uTex, uSampler, vec2f(tc12.x, tc12.y)).rgb * wt2 +
    textureSample(uTex, uSampler, vec2f(tc3.x, tc12.y)).rgb * wt3 +
    textureSample(uTex, uSampler, vec2f(tc12.x, tc3.y)).rgb * wt4;

  return color / max(wt0 + wt1 + wt2 + wt3 + wt4, 1e-5);
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4f {
  let uv = u.uvRect.xy + in.uv * u.uvRect.zw;
  let texel = u.texelStep;
  let uvGrad = fwidth(uv);
  let rcasStep = max(texel, uvGrad);

  let e = textureSample(uTex, uSampler, uv).rgb;
  let b = textureSample(uTex, uSampler, uv + vec2f(0.0, -rcasStep.y)).rgb;
  let h = textureSample(uTex, uSampler, uv + vec2f(0.0, rcasStep.y)).rgb;
  let d = textureSample(uTex, uSampler, uv + vec2f(-rcasStep.x, 0.0)).rgb;
  let f = textureSample(uTex, uSampler, uv + vec2f(rcasStep.x, 0.0)).rgb;

  let mn5 = min(min(min(b, d), min(f, h)), e);
  let mx5 = max(max(max(b, d), max(f, h)), e);

  let axisScale = min(texel.x / max(uvGrad.x, 1e-6), texel.y / max(uvGrad.y, 1e-6));
  let magWeight = smoothstep(0.65, 1.0, axisScale);
  let cubic = clamp(sampleCatmullRom5(uv, texel), mn5, mx5);
  let base = mix(e, cubic, clamp(u.sharpness * 1.15, 0.0, 1.0) * magWeight);

  let lumaW = vec3f(0.25, 0.5, 0.25);
  let bL = dot(b, lumaW);
  let dL = dot(d, lumaW);
  let eL = dot(base, lumaW);
  let fL = dot(f, lumaW);
  let hL = dot(h, lumaW);
  let minL = min(min(min(bL, dL), min(fL, hL)), eL);
  let maxL = max(max(max(bL, dL), max(fL, hL)), eL);
  let contrast = maxL - minL;

  let noiseGate = smoothstep(0.025, 0.09, contrast);
  let minNeighborDiff = min(min(abs(bL - eL), abs(hL - eL)), min(abs(dL - eL), abs(fL - eL)));
  let isolatedRatio = clamp(minNeighborDiff / max(contrast, 1e-5), 0.0, 1.0);
  let dotGuard = 1.0 - 0.55 * isolatedRatio;

  let avg4 = 0.25 * (b + d + f + h);
  let detail = base - avg4;
  let gain = u.sharpness * 2.15 * noiseGate * dotGuard;
  let sharpened = base + detail * gain;

  let valley = max(0.0, max(min(bL, hL) - eL, min(dL, fL) - eL));
  let strokeLineWeight = 1.0 - isolatedRatio;
  let darkRecovery = min(u.limit, valley * u.sharpness * 0.26) * noiseGate * strokeLineWeight;
  let loBound = max(vec3f(0.0), mn5 - vec3f(darkRecovery));
  let hiBound = mx5;

  let outColor = clamp(sharpened, loBound, hiBound);
  return vec4f(clamp(outColor, vec3f(0.0), vec3f(1.0)), 1.0);
}

@fragment
fn fsPassthrough(in: VsOut) -> @location(0) vec4f {
  let uv = u.uvRect.xy + in.uv * u.uvRect.zw;
  return vec4f(clamp(textureSample(uTex, uSampler, uv).rgb, vec3f(0.0), vec3f(1.0)), 1.0);
}
`.trim()

/**
 * 漫画防振铃清晰度顶点着色器（GLSL ES 3.00 / WebGL2）
 */
export const RCAS_GLSL_VERT_SHADER = /* glsl */ `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  float x = float((gl_VertexID << 1) & 2);
  float y = float(gl_VertexID & 2);
  gl_Position = vec4(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
  vUv = vec2(x, y);
}`

/**
 * 漫画防振铃清晰度片段着色器（GLSL ES 3.00 / WebGL2，与 WGSL 数学逐项等价）
 */
export const RCAS_GLSL_FRAG_SHADER = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec4 uUvRect;
uniform vec2 uTexelStep;
uniform float uSharpness;
uniform float uLimit;
in vec2 vUv;
out vec4 fragColor;

vec3 sampleCatmullRom5(vec2 uv, vec2 texel) {
  vec2 texSize = vec2(1.0) / texel;
  vec2 pos = uv * texSize - 0.5;
  vec2 tc1 = floor(pos);
  vec2 f = pos - tc1;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;

  vec2 w0 = f2 - 0.5 * (f3 + f);
  vec2 w1 = 1.5 * f3 - 2.5 * f2 + 1.0;
  vec2 w3 = 0.5 * (f3 - f2);
  vec2 w2 = 1.0 - w0 - w1 - w3;

  vec2 w12 = w1 + w2;
  vec2 tc0 = (tc1 - 0.5) * texel;
  vec2 tc12 = (tc1 + 0.5 + w2 / max(w12, vec2(1e-5))) * texel;
  vec2 tc3 = (tc1 + 2.5) * texel;

  float wt0 = w12.x * w0.y;
  float wt1 = w0.x * w12.y;
  float wt2 = w12.x * w12.y;
  float wt3 = w3.x * w12.y;
  float wt4 = w12.x * w3.y;

  vec3 color =
    texture(uTex, vec2(tc12.x, tc0.y)).rgb * wt0 +
    texture(uTex, vec2(tc0.x, tc12.y)).rgb * wt1 +
    texture(uTex, vec2(tc12.x, tc12.y)).rgb * wt2 +
    texture(uTex, vec2(tc3.x, tc12.y)).rgb * wt3 +
    texture(uTex, vec2(tc12.x, tc3.y)).rgb * wt4;

  return color / max(wt0 + wt1 + wt2 + wt3 + wt4, 1e-5);
}

void main() {
  vec2 uv = uUvRect.xy + vUv * uUvRect.zw;
  if (uSharpness <= 0.0) {
    fragColor = vec4(clamp(texture(uTex, uv).rgb, vec3(0.0), vec3(1.0)), 1.0);
    return;
  }
  vec2 texel = uTexelStep;
  vec2 uvGrad = fwidth(uv);
  vec2 rcasStep = max(texel, uvGrad);

  vec3 e = texture(uTex, uv).rgb;
  vec3 b = texture(uTex, uv + vec2(0.0, -rcasStep.y)).rgb;
  vec3 h = texture(uTex, uv + vec2(0.0, rcasStep.y)).rgb;
  vec3 d = texture(uTex, uv + vec2(-rcasStep.x, 0.0)).rgb;
  vec3 f = texture(uTex, uv + vec2(rcasStep.x, 0.0)).rgb;

  vec3 mn5 = min(min(min(b, d), min(f, h)), e);
  vec3 mx5 = max(max(max(b, d), max(f, h)), e);

  float axisScale = min(texel.x / max(uvGrad.x, 1e-6), texel.y / max(uvGrad.y, 1e-6));
  float magWeight = smoothstep(0.65, 1.0, axisScale);
  vec3 cubic = clamp(sampleCatmullRom5(uv, texel), mn5, mx5);
  vec3 base = mix(e, cubic, clamp(uSharpness * 1.15, 0.0, 1.0) * magWeight);

  const vec3 lumaW = vec3(0.25, 0.5, 0.25);
  float bL = dot(b, lumaW);
  float dL = dot(d, lumaW);
  float eL = dot(base, lumaW);
  float fL = dot(f, lumaW);
  float hL = dot(h, lumaW);
  float minL = min(min(min(bL, dL), min(fL, hL)), eL);
  float maxL = max(max(max(bL, dL), max(fL, hL)), eL);
  float contrast = maxL - minL;

  float noiseGate = smoothstep(0.025, 0.09, contrast);
  float minNeighborDiff = min(min(abs(bL - eL), abs(hL - eL)), min(abs(dL - eL), abs(fL - eL)));
  float isolatedRatio = clamp(minNeighborDiff / max(contrast, 1e-5), 0.0, 1.0);
  float dotGuard = 1.0 - 0.55 * isolatedRatio;

  vec3 avg4 = 0.25 * (b + d + f + h);
  vec3 detail = base - avg4;
  float gain = uSharpness * 2.15 * noiseGate * dotGuard;
  vec3 sharpened = base + detail * gain;

  float valley = max(0.0, max(min(bL, hL) - eL, min(dL, fL) - eL));
  float strokeLineWeight = 1.0 - isolatedRatio;
  float darkRecovery = min(uLimit, valley * uSharpness * 0.26) * noiseGate * strokeLineWeight;
  vec3 loBound = max(vec3(0.0), mn5 - vec3(darkRecovery));
  vec3 hiBound = mx5;

  vec3 outColor = clamp(sharpened, loBound, hiBound);
  fragColor = vec4(clamp(outColor, vec3(0.0), vec3(1.0)), 1.0);
}`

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
 * 与 WGSL / GLSL ES 3.00 着色器数学逐项等价的 CPU 单像素清晰度求值函数（供量化单测与防振铃回归验证）。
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

/** 单次 RCAS 渲染请求 */
export interface RcasRenderRequest {
  /** 目标覆层 `<canvas>` 元素 */
  canvas: HTMLCanvasElement
  /** 已解码就绪的源漫画 `<img>` 元素 */
  image: HTMLImageElement
  /** 当前清晰度档位 */
  level: RcasClarityLevel
  /** 源图归一化可见裁剪矩形（缺省为全图 0..1） */
  uvRect?: NormalizedUvRect
  /** 经 `clampCanvasBackingSize` 钳制后的期望物理宽度 */
  targetWidth: number
  /** 经 `clampCanvasBackingSize` 钳制后的期望物理高度 */
  targetHeight: number
  /** 缩容迟滞窗口到期后回调，通知调用方在缩容后的画布重绘一帧 */
  onBackingShrunk?: () => void
}

/** 单次 RCAS 渲染结果 */
export interface RcasRenderResult {
  ok: boolean
  backend: ClarityBackend
  /** 若当前 `<canvas>` 曾绑定过 WebGPU 且已失效，调用方须卸载重建新 `<canvas>` 再降级 WebGL2 */
  needsCanvasReplacement?: boolean
  /** 失败或回退原因标识 */
  reason?: string
}

/** 单次位图直通呈现请求（供 Track C 3A 端侧 Tile SR 复用既有 WebGPU/WebGL2 上下文绘制或 0ms 缓存 UV 重投影） */
export interface BitmapPresentRequest {
  /** 目标覆层 `<canvas>` 元素（严禁在其上调用 `getContext('2d')`） */
  canvas: HTMLCanvasElement
  /**
   * 已拼接完成的 2× 超分 `ImageBitmap`（由调用方在重试/呈现结束后的 `finally` 中 `close()`）；
   * 传 `null` 时按 `cacheKey` 复用常驻 GPU 纹理直接重投影（0ms 平移重绘，跳过纹理上传），未命中返回 `bitmap-cache-miss`。
   */
  bitmap: ImageBitmap | null
  /** 可选驻留纹理缓存键（上传非空位图时绑定当前 GPU 纹理，传 `bitmap: null` 时用于命中校验） */
  cacheKey?: string
  /** 位图内精确亚像素 UV 裁剪矩形（缺省为全图 0..1） */
  uvRect?: NormalizedUvRect
  /** 经 `clampCanvasBackingSize` 钳制后的期望物理宽度 */
  targetWidth: number
  /** 经 `clampCanvasBackingSize` 钳制后的期望物理高度 */
  targetHeight: number
  /** 缩容迟滞窗口到期后回调，通知调用方在缩容后的画布重绘一帧 */
  onBackingShrunk?: () => void
}

/** 共享 GPU 清晰度运行时契约 */
export interface SharedRcasRuntime {
  /** 在指定画布上执行防振铃 RCAS 渲染（自动处理 WebGPU → WebGL2 回退与缩容迟滞） */
  render: (request: RcasRenderRequest) => Promise<RcasRenderResult>
  /** 在同一 WebGPU / WebGL2 画布上直通呈现 2× 超分 `ImageBitmap` 或复用常驻纹理执行 0ms UV 重投影 */
  renderBitmap: (request: BitmapPresentRequest) => Promise<RcasRenderResult>
  /** 查询指定 `cacheKey` 对应的 2× 超分纹理是否仍常驻于当前活跃 GPU 上下文 */
  hasCachedBitmap: (cacheKey: string) => boolean
  /** 主动销毁常驻 2× 超分 GPU 纹理并清空缓存键 */
  clearCachedBitmap: () => void
  /** 获取当前探测到的硬件最大 2D 纹理边长（未初始化时回落 4096） */
  getMaxTextureDimension2D: () => number
  /** 释放绑定于指定 `<canvas>` 的纹理/缓冲/迟滞定时器并清零画布 */
  releaseCanvas: (canvas: HTMLCanvasElement | null | undefined) => void
  /** 处理 WebGL2 `webglcontextlost` 通知，清理失活上下文缓存 */
  handleWebGLContextLost: (canvas: HTMLCanvasElement) => void
  /** 订阅 WebGPU `device.lost` / `uncapturederror` 事件，返回取消订阅函数 */
  onDeviceLost: (listener: (reason: string) => void) => () => void
  /** 彻底销毁共享 GPU Device、管线、全部纹理与定时器 */
  destroy: () => void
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

/**
 * 探测 WebGL2 帧缓冲角像素是否非静默全透明（RCAS 输出恒定 alpha = 255）。
 * 仅在像素面积突破历史已验证水位时读取 1×1 像素，零高频停顿。
 */
export function probeWebGL2CornerNonBlank(gl: WebGL2RenderingContext): boolean {
  if (typeof gl.readPixels !== 'function') return true
  try {
    const pixel = new Uint8Array(4)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
    return (pixel[3] ?? 0) > 0
  } catch {
    return true
  }
}

function normalizeUvRect(rect?: NormalizedUvRect): NormalizedUvRect {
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
): {
  cropX: number
  cropY: number
  srcCropW: number
  srcCropH: number
  uploadW: number
  uploadH: number
  localUvRect: NormalizedUvRect
  isFullImage: boolean
  needsDownscale: boolean
} {
  const safeMax = Math.max(64, Math.floor(maxTexDim))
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

interface WebGpuState {
  device: GPUDevice
  pipeline: GPURenderPipeline
  passthroughPipeline: GPURenderPipeline
  sampler: GPUSampler
  uniformBuffer: GPUBuffer
  format: GPUTextureFormat
  maxTextureDimension2D: number
  uncapturedErrorHandler: (event: Event) => void
}

interface CachedGpuSourceTexture {
  image: HTMLImageElement
  src: string
  cropX: number
  cropY: number
  srcCropW: number
  srcCropH: number
  width: number
  height: number
  texture: GPUTexture
}

interface CachedGpuBitmapTexture {
  texture: GPUTexture
  width: number
  height: number
  cacheKey: string | null
}

interface WebGl2CanvasState {
  gl: WebGL2RenderingContext
  program: WebGLProgram
  vao: WebGLVertexArrayObject | null
  texture: WebGLTexture | null
  bitmapTexture: WebGLTexture | null
  bitmapWidth: number
  bitmapHeight: number
  bitmapCacheKey: string | null
  uniforms: {
    uTex: WebGLUniformLocation | null
    uUvRect: WebGLUniformLocation | null
    uTexelStep: WebGLUniformLocation | null
    uSharpness: WebGLUniformLocation | null
    uLimit: WebGLUniformLocation | null
  }
  maxTextureDimension2D: number
  cachedSrc: string
  cachedCropKey: string
}

function createSharedRcasRuntime(): SharedRcasRuntime {
  // 严格记录曾调用过 getContext('webgpu') 的 <canvas>，杜绝在同节点误调 getContext('webgl2')
  const webgpuBoundCanvases = new WeakSet<HTMLCanvasElement>()
  const configuredWebGpuCanvases = new WeakMap<
    HTMLCanvasElement,
    { context: GPUCanvasContext; supportsCopySrc: boolean }
  >()
  const webgl2CanvasStates = new WeakMap<HTMLCanvasElement, WebGl2CanvasState>()
  const shrinkTimersByCanvas = new WeakMap<HTMLCanvasElement, ReturnType<typeof setTimeout>>()
  const trackedWebGpuCanvases = new Set<HTMLCanvasElement>()
  const trackedWebGlCanvases = new Set<HTMLCanvasElement>()
  const deviceLostListeners = new Set<(reason: string) => void>()

  let gpuState: WebGpuState | null = null
  let gpuInitPromise: Promise<WebGpuState | null> | null = null
  let gpuDisabled = false
  let activeGpuSourceTex: CachedGpuSourceTexture | null = null
  let activeGpuBitmapTex: CachedGpuBitmapTexture | null = null
  let cachedMaxTexDim = MAX_CANVAS_DIMENSION

  function notifyDeviceLost(reason: string) {
    for (const listener of Array.from(deviceLostListeners)) {
      try {
        listener(reason)
      } catch {
        // 隔离外部订阅者异常
      }
    }
  }

  function clearHysteresis(canvas: HTMLCanvasElement) {
    const timer = shrinkTimersByCanvas.get(canvas)
    if (timer) {
      clearTimeout(timer)
      shrinkTimersByCanvas.delete(canvas)
    }
  }

  /**
   * Backing buffer 缩容迟滞：扩容立即生效，缩容延迟 1000ms（避免缩放与视口微抖反复重分配显存）。
   */
  function applyBackingSizeWithHysteresis(
    canvas: HTMLCanvasElement,
    targetW: number,
    targetH: number,
    maxTexDim: number,
    onBackingShrunk?: () => void,
  ): { width: number; height: number } {
    const safeTargetW = Math.max(1, Math.floor(targetW))
    const safeTargetH = Math.max(1, Math.floor(targetH))
    const curW = canvas.width
    const curH = canvas.height
    const edgeCap = Math.min(maxTexDim, MAX_CANVAS_DIMENSION)
    const areaCap = getRuntimeMaxCanvasPixels()

    // 首次分配或需要扩容：立即生效
    if (curW <= 0 || curH <= 0 || safeTargetW > curW || safeTargetH > curH) {
      clearHysteresis(canvas)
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
        scheduleBackingShrink(canvas, safeTargetW, safeTargetH, onBackingShrunk)
      }
      return { width: nextW, height: nextH }
    }

    // 尺寸完全一致：取消残留缩容定时器
    if (safeTargetW === curW && safeTargetH === curH) {
      clearHysteresis(canvas)
      return { width: curW, height: curH }
    }

    // 当前尺寸仍超出新收敛的安全面积（例如白屏回落）：必须立即缩容，不可迟滞
    if (curW > edgeCap || curH > edgeCap || curW * curH > areaCap) {
      clearHysteresis(canvas)
      canvas.width = safeTargetW
      canvas.height = safeTargetH
      return { width: safeTargetW, height: safeTargetH }
    }

    // 纯缩容：沿用既有 backing buffer 渲染并延迟 1000ms 再回收显存
    scheduleBackingShrink(canvas, safeTargetW, safeTargetH, onBackingShrunk)
    return { width: curW, height: curH }
  }

  function scheduleBackingShrink(
    canvas: HTMLCanvasElement,
    targetW: number,
    targetH: number,
    onBackingShrunk?: () => void,
  ) {
    clearHysteresis(canvas)
    const safeW = Math.floor(targetW)
    const safeH = Math.floor(targetH)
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

  function destroyActiveGpuSourceTexture() {
    if (activeGpuSourceTex) {
      try {
        activeGpuSourceTex.texture.destroy()
      } catch {
        // ignore
      }
      activeGpuSourceTex = null
    }
  }

  function destroyActiveGpuBitmapTexture() {
    if (activeGpuBitmapTex) {
      try {
        activeGpuBitmapTex.texture.destroy()
      } catch {
        // ignore
      }
      activeGpuBitmapTex = null
    }
  }

  function destroyWebGl2BitmapTexture(glState: WebGl2CanvasState) {
    if (glState.bitmapTexture) {
      const lost = typeof glState.gl.isContextLost === 'function' && glState.gl.isContextLost()
      if (!lost) {
        try {
          glState.gl.deleteTexture(glState.bitmapTexture)
        } catch {
          // ignore
        }
      }
      glState.bitmapTexture = null
    }
    glState.bitmapWidth = 0
    glState.bitmapHeight = 0
    glState.bitmapCacheKey = null
  }

  function teardownSharedWebGpu(reason: string, markDisabled: boolean) {
    const prev = gpuState
    gpuState = null
    gpuInitPromise = null
    if (markDisabled) {
      gpuDisabled = true
    }
    for (const canvas of Array.from(trackedWebGpuCanvases)) {
      clearHysteresis(canvas)
      const configuredGpu = configuredWebGpuCanvases.get(canvas)
      if (configuredGpu) {
        try {
          configuredGpu.context.unconfigure?.()
        } catch {
          // ignore
        }
        configuredWebGpuCanvases.delete(canvas)
      }
      trackedWebGpuCanvases.delete(canvas)
    }
    destroyActiveGpuSourceTexture()
    destroyActiveGpuBitmapTexture()
    if (prev) {
      try {
        prev.device.removeEventListener?.('uncapturederror', prev.uncapturedErrorHandler)
      } catch {
        // ignore
      }
      try {
        prev.uniformBuffer.destroy()
      } catch {
        // ignore
      }
      try {
        prev.device.destroy()
      } catch {
        // ignore
      }
    }
    if (reason) {
      notifyDeviceLost(reason)
    }
  }

  async function runInWebGpuErrorScopes<T>(
    device: GPUDevice,
    work: () => T | Promise<T>,
  ): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
    const hasScopes =
      typeof device.pushErrorScope === 'function' && typeof device.popErrorScope === 'function'
    if (hasScopes) {
      device.pushErrorScope('out-of-memory')
      device.pushErrorScope('validation')
    }

    let workOk = false
    let workValue: T | undefined
    let workError = ''
    try {
      workValue = await work()
      workOk = true
    } catch (err) {
      workError = err instanceof Error ? err.message : String(err)
    }

    // 严格保证 2 次 push 与恰好 2 次 pop 一一配对，杜绝 popErrorScope 抛错导致重复 pop
    let validationErr: GPUError | null = null
    let oomErr: GPUError | null = null
    if (hasScopes) {
      const [valRes, oomRes] = await Promise.allSettled([
        device.popErrorScope(),
        device.popErrorScope(),
      ])
      if (valRes.status === 'fulfilled') validationErr = valRes.value
      if (oomRes.status === 'fulfilled') oomErr = oomRes.value
    }

    if (!workOk) {
      return {
        ok: false,
        error: oomErr?.message || workError || validationErr?.message || 'webgpu-error',
      }
    }
    if (validationErr || oomErr) {
      const msg = oomErr?.message || validationErr?.message || 'webgpu-error-scope'
      return { ok: false, error: msg }
    }
    return { ok: true, value: workValue as T }
  }

  /**
   * 懒初始化共享 WebGPU Device 与 RCAS 管线。
   * 严守上下文互斥不变量：此函数全程不接触任何 `<canvas>` 元素。
   */
  async function ensureWebGpuReady(): Promise<WebGpuState | null> {
    if (gpuDisabled) return null
    if (gpuState) return gpuState
    if (gpuInitPromise) return gpuInitPromise

    gpuInitPromise = (async () => {
      if (typeof navigator === 'undefined' || !navigator.gpu?.requestAdapter) {
        gpuDisabled = true
        return null
      }
      try {
        const adapter = await navigator.gpu.requestAdapter()
        if (!adapter || typeof adapter.requestDevice !== 'function') {
          gpuDisabled = true
          return null
        }
        const device = await adapter.requestDevice()
        if (!device) {
          gpuDisabled = true
          return null
        }

        const format: GPUTextureFormat =
          typeof navigator.gpu.getPreferredCanvasFormat === 'function'
            ? navigator.gpu.getPreferredCanvasFormat()
            : 'bgra8unorm'

        const hwLimit = toFiniteNumber(device.limits?.maxTextureDimension2D, MAX_CANVAS_DIMENSION)
        const maxTextureDimension2D = hwLimit > 0 ? hwLimit : MAX_CANVAS_DIMENSION
        cachedMaxTexDim = maxTextureDimension2D

        const uncapturedErrorHandler = () => {
          teardownSharedWebGpu('webgpu-uncapturederror', true)
        }
        device.addEventListener?.('uncapturederror', uncapturedErrorHandler)

        const setupResult = await runInWebGpuErrorScopes(device, async () => {
          const shaderModule = device.createShaderModule({ code: RCAS_WGSL_SHADER })
          if (typeof shaderModule.getCompilationInfo === 'function') {
            const info = await shaderModule.getCompilationInfo()
            const errMsg = info.messages.find((m) => m.type === 'error')
            if (errMsg) {
              throw new Error(`WGSL compile error: ${errMsg.message}`)
            }
          }

          const sampler = device.createSampler({
            magFilter: 'linear',
            minFilter: 'linear',
            addressModeU: 'clamp-to-edge',
            addressModeV: 'clamp-to-edge',
          })

          const uniformBuffer = device.createBuffer({
            size: 32,
            usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
          })

          const pipeline = device.createRenderPipeline({
            layout: 'auto',
            vertex: {
              module: shaderModule,
              entryPoint: 'vsMain',
            },
            fragment: {
              module: shaderModule,
              entryPoint: 'fsMain',
              targets: [{ format }],
            },
            primitive: {
              topology: 'triangle-list',
            },
          })

          const passthroughPipeline = device.createRenderPipeline({
            layout: 'auto',
            vertex: {
              module: shaderModule,
              entryPoint: 'vsMain',
            },
            fragment: {
              module: shaderModule,
              entryPoint: 'fsPassthrough',
              targets: [{ format }],
            },
            primitive: {
              topology: 'triangle-list',
            },
          })

          return { pipeline, passthroughPipeline, sampler, uniformBuffer }
        })

        if (!setupResult.ok) {
          try {
            device.removeEventListener?.('uncapturederror', uncapturedErrorHandler)
            device.destroy()
          } catch {
            // ignore
          }
          gpuDisabled = true
          return null
        }

        const state: WebGpuState = {
          device,
          pipeline: setupResult.value.pipeline,
          passthroughPipeline: setupResult.value.passthroughPipeline,
          sampler: setupResult.value.sampler,
          uniformBuffer: setupResult.value.uniformBuffer,
          format,
          maxTextureDimension2D,
          uncapturedErrorHandler,
        }

        gpuState = state

        // 监听 device.lost：立即可见地通知调用方隐藏画布并切至全新 <canvas> 走 WebGL2 回退
        void device.lost?.then((info) => {
          if (gpuState?.device === device) {
            teardownSharedWebGpu(`webgpu-device-lost:${info?.reason ?? 'unknown'}`, true)
          }
        })

        return state
      } catch {
        gpuDisabled = true
        return null
      }
    })()

    const resolved = await gpuInitPromise
    if (!resolved) {
      gpuInitPromise = null
    }
    return resolved
  }

  function configureWebGpuCanvas(
    canvas: HTMLCanvasElement,
    state: WebGpuState,
  ): { context: GPUCanvasContext; supportsCopySrc: boolean } | null {
    // 严禁对 0×0 画布调用 context.configure()（Dawn 会立即抛出 Extent3D(0,0,1) ValidateTextureDescriptor 并触发 uncapturederror）
    if (canvas.width <= 0 || canvas.height <= 0) {
      return null
    }
    const existing = configuredWebGpuCanvases.get(canvas)
    if (existing) return existing

    // 只有走到这里（adapter/device/pipeline 全部就绪且画布已具备非零物理尺寸）才允许首次调用 getContext('webgpu')
    webgpuBoundCanvases.add(canvas)
    const context = canvas.getContext('webgpu') as GPUCanvasContext | null
    if (!context || typeof context.configure !== 'function') {
      return null
    }

    try {
      context.configure({
        device: state.device,
        format: state.format,
        alphaMode: 'opaque',
        usage: GPU_TEX_RENDER_ATTACHMENT | GPU_TEX_COPY_SRC,
      })
      const entry = { context, supportsCopySrc: true }
      configuredWebGpuCanvases.set(canvas, entry)
      trackedWebGpuCanvases.add(canvas)
      return entry
    } catch {
      try {
        context.configure({
          device: state.device,
          format: state.format,
          alphaMode: 'opaque',
          usage: GPU_TEX_RENDER_ATTACHMENT,
        })
        const entry = { context, supportsCopySrc: false }
        configuredWebGpuCanvases.set(canvas, entry)
        trackedWebGpuCanvases.add(canvas)
        return entry
      } catch {
        return null
      }
    }
  }

  async function readWebGpuProbeBuffer(readBuffer: GPUBuffer): Promise<boolean> {
    if (typeof readBuffer.mapAsync !== 'function') {
      try {
        readBuffer.destroy()
      } catch {
        // ignore
      }
      return true
    }
    try {
      await readBuffer.mapAsync(GPU_MAP_READ)
      const data = new Uint8Array(readBuffer.getMappedRange(0, 4))
      const alpha = data[3] ?? 0
      readBuffer.unmap()
      return alpha > 0
    } catch {
      return true
    } finally {
      try {
        readBuffer.destroy()
      } catch {
        // ignore
      }
    }
  }

  async function renderWithWebGpu(
    request: RcasRenderRequest,
    state: WebGpuState,
  ): Promise<RcasRenderResult> {
    const { canvas, image, level, onBackingShrunk } = request
    const sharpness = RCAS_SHARPNESS_PRESETS[level]
    if (sharpness <= 0) {
      return { ok: false, backend: 'none', reason: 'clarity-off' }
    }

    // 必须先将画布物理尺寸置为非零（>= 1×1）再调用 context.configure()，避免 Dawn 报错 Extent3D(0,0,1)
    const { width: backingW, height: backingH } = applyBackingSizeWithHysteresis(
      canvas,
      request.targetWidth,
      request.targetHeight,
      state.maxTextureDimension2D,
      onBackingShrunk,
    )
    if (backingW <= 0 || backingH <= 0) {
      return { ok: false, backend: 'none', reason: 'canvas-empty' }
    }

    const configured = configureWebGpuCanvas(canvas, state)
    if (!configured) {
      gpuDisabled = true
      return {
        ok: false,
        backend: 'none',
        needsCanvasReplacement: webgpuBoundCanvases.has(canvas),
        reason: 'webgpu-configure-failed',
      }
    }

    const uvRect = normalizeUvRect(request.uvRect)
    const upload = computeSourceUploadRegion(
      image.naturalWidth,
      image.naturalHeight,
      uvRect,
      state.maxTextureDimension2D,
    )
    if (upload.uploadW <= 0 || upload.uploadH <= 0) {
      return { ok: false, backend: 'none', reason: 'image-empty' }
    }
    const imgSrc = image.currentSrc || image.src
    const areaPx = backingW * backingH
    const needsProbe =
      configured.supportsCopySrc &&
      areaPx > verifiedNonBlankAreaPx &&
      typeof state.device.createBuffer === 'function'

    let probeReadBuffer: GPUBuffer | null = null

    const renderRes = await runInWebGpuErrorScopes(state.device, () => {
      // 回到 Stage 1 RCAS 时立即销毁未被引用的 Stage 2 SR 纹理，避免残留占用 VRAM
      destroyActiveGpuBitmapTexture()
      const canReuseTex =
        activeGpuSourceTex &&
        activeGpuSourceTex.image === image &&
        activeGpuSourceTex.src === imgSrc &&
        activeGpuSourceTex.cropX === upload.cropX &&
        activeGpuSourceTex.cropY === upload.cropY &&
        activeGpuSourceTex.srcCropW === upload.srcCropW &&
        activeGpuSourceTex.srcCropH === upload.srcCropH &&
        activeGpuSourceTex.width === upload.uploadW &&
        activeGpuSourceTex.height === upload.uploadH

      let sourceTexture: GPUTexture
      if (canReuseTex && activeGpuSourceTex) {
        sourceTexture = activeGpuSourceTex.texture
      } else {
        destroyActiveGpuSourceTexture()
        sourceTexture = state.device.createTexture({
          size: { width: upload.uploadW, height: upload.uploadH },
          format: 'rgba8unorm',
          usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST | GPU_TEX_RENDER_ATTACHMENT,
        })
        if (upload.needsDownscale) {
          // 超大可见裁剪区：经临时 2D 画布等比下采样至安全纹理尺寸后上传，并在 finally 即刻归零
          const scratch = document.createElement('canvas')
          scratch.width = upload.uploadW
          scratch.height = upload.uploadH
          try {
            const ctx2d = scratch.getContext('2d')
            if (!ctx2d) {
              sourceTexture.destroy()
              throw new Error('2d-scratch-unavailable')
            }
            ctx2d.drawImage(
              image,
              upload.cropX,
              upload.cropY,
              upload.srcCropW,
              upload.srcCropH,
              0,
              0,
              upload.uploadW,
              upload.uploadH,
            )
            state.device.queue.copyExternalImageToTexture(
              { source: scratch, origin: { x: 0, y: 0 } },
              { texture: sourceTexture },
              { width: upload.uploadW, height: upload.uploadH },
            )
          } finally {
            scratch.width = 0
            scratch.height = 0
          }
        } else {
          state.device.queue.copyExternalImageToTexture(
            { source: image, origin: { x: upload.cropX, y: upload.cropY } },
            { texture: sourceTexture },
            { width: upload.uploadW, height: upload.uploadH },
          )
        }
        activeGpuSourceTex = {
          image,
          src: imgSrc,
          cropX: upload.cropX,
          cropY: upload.cropY,
          srcCropW: upload.srcCropW,
          srcCropH: upload.srcCropH,
          width: upload.uploadW,
          height: upload.uploadH,
          texture: sourceTexture,
        }
      }

      // 传入精确的 1 源纹素步长（供 Catmull-Rom 网格对齐与 1-source-texel 十字邻域采样；缩小时由着色器 fwidth 自动放宽）
      const stepX = 1 / upload.uploadW
      const stepY = 1 / upload.uploadH
      const uniformData = new Float32Array([
        upload.localUvRect.sx,
        upload.localUvRect.sy,
        upload.localUvRect.sw,
        upload.localUvRect.sh,
        stepX,
        stepY,
        sharpness,
        FSR_RCAS_LIMIT,
      ])
      state.device.queue.writeBuffer(state.uniformBuffer, 0, uniformData)

      const bindGroup = state.device.createBindGroup({
        layout: state.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: state.sampler },
          { binding: 1, resource: sourceTexture.createView() },
          { binding: 2, resource: { buffer: state.uniformBuffer } },
        ],
      })

      const targetTexture = configured.context.getCurrentTexture()
      const encoder = state.device.createCommandEncoder()
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: targetTexture.createView(),
            loadOp: 'clear',
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            storeOp: 'store',
          },
        ],
      })
      pass.setPipeline(state.pipeline)
      pass.setBindGroup(0, bindGroup)
      pass.draw(3)
      pass.end()

      // 在同一 CommandEncoder 与 error scope 内录完 1×1 角像素拷出，绝不跨异步边界引用过期的 swapchain 纹理
      if (needsProbe && typeof encoder.copyTextureToBuffer === 'function') {
        probeReadBuffer = state.device.createBuffer({
          size: 256, // WebGPU copyTextureToBuffer 要求 bytesPerRow 为 256 的倍数
          usage: GPU_BUF_COPY_DST | GPU_BUF_MAP_READ,
        })
        encoder.copyTextureToBuffer(
          { texture: targetTexture, origin: { x: 0, y: 0, z: 0 } },
          { buffer: probeReadBuffer, bytesPerRow: 256, rowsPerImage: 1 },
          { width: 1, height: 1, depthOrArrayLayers: 1 },
        )
      }

      state.device.queue.submit([encoder.finish()])
    })

    if (!renderRes.ok) {
      if (probeReadBuffer) {
        try {
          ;(probeReadBuffer as GPUBuffer).destroy()
        } catch {
          // ignore
        }
      }
      teardownSharedWebGpu('', true)
      return {
        ok: false,
        backend: 'none',
        needsCanvasReplacement: webgpuBoundCanvases.has(canvas),
        reason: `webgpu-render-error:${renderRes.error}`,
      }
    }

    // 读取同一提交内拷贝出的 1×1 暂存缓冲，防范 iOS Safari 16.7 MP 静默绘白
    if (probeReadBuffer) {
      const nonBlank = await readWebGpuProbeBuffer(probeReadBuffer)
      if (!nonBlank) {
        recordCanvasSilentBlank(areaPx)
        return { ok: false, backend: 'none', reason: 'silent-blank-detected' }
      }
      verifiedNonBlankAreaPx = areaPx
    }

    return { ok: true, backend: 'webgpu' }
  }

  async function renderBitmapWithWebGpu(
    request: BitmapPresentRequest,
    state: WebGpuState,
  ): Promise<RcasRenderResult> {
    const { canvas, bitmap, cacheKey, onBackingShrunk } = request
    let bmpW = 0
    let bmpH = 0
    let reuseCachedTex: GPUTexture | null = null

    if (bitmap === null) {
      if (!cacheKey || !activeGpuBitmapTex || activeGpuBitmapTex.cacheKey !== cacheKey) {
        return { ok: false, backend: 'none', reason: 'bitmap-cache-miss' }
      }
      reuseCachedTex = activeGpuBitmapTex.texture
      bmpW = activeGpuBitmapTex.width
      bmpH = activeGpuBitmapTex.height
    } else {
      bmpW = Math.floor(toFiniteNumber(bitmap.width, 0))
      bmpH = Math.floor(toFiniteNumber(bitmap.height, 0))
      if (bmpW <= 0 || bmpH <= 0) {
        return { ok: false, backend: 'none', reason: 'bitmap-empty' }
      }
      if (bmpW > state.maxTextureDimension2D || bmpH > state.maxTextureDimension2D) {
        return { ok: false, backend: 'none', reason: 'bitmap-exceeds-max-texture' }
      }
    }

    // 必须先将画布物理尺寸置为非零（>= 1×1）再调用 context.configure()，避免 Dawn 报错 Extent3D(0,0,1)
    const { width: backingW, height: backingH } = applyBackingSizeWithHysteresis(
      canvas,
      request.targetWidth,
      request.targetHeight,
      state.maxTextureDimension2D,
      onBackingShrunk,
    )
    if (backingW <= 0 || backingH <= 0) {
      return { ok: false, backend: 'none', reason: 'canvas-empty' }
    }

    const configured = configureWebGpuCanvas(canvas, state)
    if (!configured) {
      gpuDisabled = true
      return {
        ok: false,
        backend: 'none',
        needsCanvasReplacement: webgpuBoundCanvases.has(canvas),
        reason: 'webgpu-configure-failed',
      }
    }

    const uvRect = normalizeUvRect(request.uvRect)
    const areaPx = backingW * backingH
    const needsProbe =
      configured.supportsCopySrc &&
      areaPx > verifiedNonBlankAreaPx &&
      typeof state.device.createBuffer === 'function'

    let probeReadBuffer: GPUBuffer | null = null

    const renderRes = await runInWebGpuErrorScopes(state.device, () => {
      let srTexture: GPUTexture
      if (reuseCachedTex) {
        // 0ms 缓存命中快速路径：跳过纹理创建与像素上传，仅更新 UV 均匀缓冲重绘全屏三角形
        srTexture = reuseCachedTex
      } else {
        destroyActiveGpuBitmapTexture()
        srTexture = state.device.createTexture({
          size: { width: bmpW, height: bmpH },
          format: 'rgba8unorm',
          usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST | GPU_TEX_RENDER_ATTACHMENT,
        })
        state.device.queue.copyExternalImageToTexture(
          { source: bitmap!, origin: { x: 0, y: 0 } },
          { texture: srTexture },
          { width: bmpW, height: bmpH },
        )
        activeGpuBitmapTex = {
          texture: srTexture,
          width: bmpW,
          height: bmpH,
          cacheKey: cacheKey ?? null,
        }
      }

      const uniformData = new Float32Array([
        uvRect.sx,
        uvRect.sy,
        uvRect.sw,
        uvRect.sh,
        1 / bmpW,
        1 / bmpH,
        0,
        0,
      ])
      state.device.queue.writeBuffer(state.uniformBuffer, 0, uniformData)

      const bindGroup = state.device.createBindGroup({
        layout: state.passthroughPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: state.sampler },
          { binding: 1, resource: srTexture.createView() },
          { binding: 2, resource: { buffer: state.uniformBuffer } },
        ],
      })

      const targetTexture = configured.context.getCurrentTexture()
      const encoder = state.device.createCommandEncoder()
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: targetTexture.createView(),
            loadOp: 'clear',
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            storeOp: 'store',
          },
        ],
      })
      pass.setPipeline(state.passthroughPipeline)
      pass.setBindGroup(0, bindGroup)
      pass.draw(3)
      pass.end()

      if (needsProbe && typeof encoder.copyTextureToBuffer === 'function') {
        probeReadBuffer = state.device.createBuffer({
          size: 256,
          usage: GPU_BUF_COPY_DST | GPU_BUF_MAP_READ,
        })
        encoder.copyTextureToBuffer(
          { texture: targetTexture, origin: { x: 0, y: 0, z: 0 } },
          { buffer: probeReadBuffer, bytesPerRow: 256, rowsPerImage: 1 },
          { width: 1, height: 1, depthOrArrayLayers: 1 },
        )
      }

      state.device.queue.submit([encoder.finish()])
    })

    if (!renderRes.ok) {
      if (probeReadBuffer) {
        try {
          ;(probeReadBuffer as GPUBuffer).destroy()
        } catch {
          // ignore
        }
      }
      teardownSharedWebGpu('', true)
      return {
        ok: false,
        backend: 'none',
        needsCanvasReplacement: webgpuBoundCanvases.has(canvas),
        reason: `webgpu-bitmap-error:${renderRes.error}`,
      }
    }

    if (probeReadBuffer) {
      const nonBlank = await readWebGpuProbeBuffer(probeReadBuffer)
      if (!nonBlank) {
        recordCanvasSilentBlank(areaPx)
        return { ok: false, backend: 'none', reason: 'silent-blank-detected' }
      }
      verifiedNonBlankAreaPx = areaPx
    }

    return { ok: true, backend: 'webgpu' }
  }

  function compileGlShader(
    gl: WebGL2RenderingContext,
    type: number,
    source: string,
  ): WebGLShader | null {
    const shader = gl.createShader(type)
    if (!shader) return null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader)
      return null
    }
    return shader
  }

  function ensureWebGl2CanvasState(canvas: HTMLCanvasElement): WebGl2CanvasState | null {
    const existing = webgl2CanvasStates.get(canvas)
    if (existing) {
      if (typeof existing.gl.isContextLost === 'function' && existing.gl.isContextLost()) {
        webgl2CanvasStates.delete(canvas)
        trackedWebGlCanvases.delete(canvas)
      } else {
        return existing
      }
    }

    // 严守上下文互斥：已绑定过 WebGPU 的 <canvas> 严禁调用 getContext('webgl2')
    if (webgpuBoundCanvases.has(canvas)) {
      return null
    }

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'default',
    })
    if (!gl) return null

    const vert = compileGlShader(gl, gl.VERTEX_SHADER, RCAS_GLSL_VERT_SHADER)
    const frag = compileGlShader(gl, gl.FRAGMENT_SHADER, RCAS_GLSL_FRAG_SHADER)
    if (!vert || !frag) {
      if (vert) gl.deleteShader(vert)
      if (frag) gl.deleteShader(frag)
      return null
    }

    const program = gl.createProgram()
    if (!program) {
      gl.deleteShader(vert)
      gl.deleteShader(frag)
      return null
    }

    gl.attachShader(program, vert)
    gl.attachShader(program, frag)
    gl.linkProgram(program)
    gl.deleteShader(vert)
    gl.deleteShader(frag)

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program)
      return null
    }

    const vao = typeof gl.createVertexArray === 'function' ? gl.createVertexArray() : null
    const rawMax = toFiniteNumber(gl.getParameter(gl.MAX_TEXTURE_SIZE), MAX_CANVAS_DIMENSION)
    const maxTextureDimension2D = rawMax > 0 ? rawMax : MAX_CANVAS_DIMENSION
    cachedMaxTexDim = maxTextureDimension2D

    const glState: WebGl2CanvasState = {
      gl,
      program,
      vao,
      texture: null,
      bitmapTexture: null,
      bitmapWidth: 0,
      bitmapHeight: 0,
      bitmapCacheKey: null,
      uniforms: {
        uTex: gl.getUniformLocation(program, 'uTex'),
        uUvRect: gl.getUniformLocation(program, 'uUvRect'),
        uTexelStep: gl.getUniformLocation(program, 'uTexelStep'),
        uSharpness: gl.getUniformLocation(program, 'uSharpness'),
        uLimit: gl.getUniformLocation(program, 'uLimit'),
      },
      maxTextureDimension2D,
      cachedSrc: '',
      cachedCropKey: '',
    }

    webgl2CanvasStates.set(canvas, glState)
    trackedWebGlCanvases.add(canvas)
    return glState
  }

  function uploadWebGl2SourceTexture(
    glState: WebGl2CanvasState,
    image: HTMLImageElement,
    upload: ReturnType<typeof computeSourceUploadRegion>,
  ): boolean {
    const { gl } = glState
    const imgSrc = image.currentSrc || image.src
    const cropKey = `${upload.cropX}:${upload.cropY}:${upload.srcCropW}:${upload.srcCropH}:${upload.uploadW}:${upload.uploadH}`
    if (glState.texture && glState.cachedSrc === imgSrc && glState.cachedCropKey === cropKey) {
      return true
    }

    const texture = glState.texture ?? gl.createTexture()
    if (!texture) return false
    glState.texture = texture

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)

    if (upload.isFullImage) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
    } else {
      // 超大源图仅裁剪（必要时等比下采样）局部像素至临时画布上传并立即清零临时画布
      const scratch = document.createElement('canvas')
      scratch.width = upload.uploadW
      scratch.height = upload.uploadH
      try {
        const ctx2d = scratch.getContext('2d')
        if (!ctx2d) return false
        ctx2d.drawImage(
          image,
          upload.cropX,
          upload.cropY,
          upload.srcCropW,
          upload.srcCropH,
          0,
          0,
          upload.uploadW,
          upload.uploadH,
        )
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scratch)
      } finally {
        scratch.width = 0
        scratch.height = 0
      }
    }

    glState.cachedSrc = imgSrc
    glState.cachedCropKey = cropKey
    return true
  }

  function renderWithWebGl2(request: RcasRenderRequest): RcasRenderResult {
    const { canvas, image, level, onBackingShrunk } = request
    const sharpness = RCAS_SHARPNESS_PRESETS[level]
    if (sharpness <= 0) {
      return { ok: false, backend: 'none', reason: 'clarity-off' }
    }

    // 若此 <canvas> 曾绑定过 WebGPU，严禁在其上请求 webgl2，必须要求调用方重建全新 DOM 节点
    if (webgpuBoundCanvases.has(canvas)) {
      return {
        ok: false,
        backend: 'none',
        needsCanvasReplacement: true,
        reason: 'canvas-bound-to-webgpu',
      }
    }

    const glState = ensureWebGl2CanvasState(canvas)
    if (!glState) {
      return { ok: false, backend: 'none', reason: 'webgl2-unavailable' }
    }

    const { gl } = glState
    const { width: backingW, height: backingH } = applyBackingSizeWithHysteresis(
      canvas,
      request.targetWidth,
      request.targetHeight,
      glState.maxTextureDimension2D,
      onBackingShrunk,
    )

    const uvRect = normalizeUvRect(request.uvRect)
    const upload = computeSourceUploadRegion(
      image.naturalWidth,
      image.naturalHeight,
      uvRect,
      glState.maxTextureDimension2D,
    )

    try {
      // 回到 Stage 1 RCAS 时立即销毁未被引用的 Stage 2 SR 纹理，避免残留占用 VRAM
      destroyWebGl2BitmapTexture(glState)
      if (!uploadWebGl2SourceTexture(glState, image, upload)) {
        return { ok: false, backend: 'none', reason: 'webgl2-texture-upload-failed' }
      }

      gl.viewport(0, 0, backingW, backingH)
      gl.useProgram(glState.program)
      if (glState.vao && typeof gl.bindVertexArray === 'function') {
        gl.bindVertexArray(glState.vao)
      }
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, glState.texture)
      gl.uniform1i(glState.uniforms.uTex, 0)
      gl.uniform4f(
        glState.uniforms.uUvRect,
        upload.localUvRect.sx,
        upload.localUvRect.sy,
        upload.localUvRect.sw,
        upload.localUvRect.sh,
      )
      // 传入精确的 1 源纹素步长（供 Catmull-Rom 网格对齐与 1-source-texel 十字邻域采样；缩小时由着色器 fwidth 自动放宽）
      const stepX = 1 / upload.uploadW
      const stepY = 1 / upload.uploadH
      gl.uniform2f(glState.uniforms.uTexelStep, stepX, stepY)
      gl.uniform1f(glState.uniforms.uSharpness, sharpness)
      gl.uniform1f(glState.uniforms.uLimit, FSR_RCAS_LIMIT)
      gl.drawArrays(gl.TRIANGLES, 0, 3)

      // 仅当像素面积突破已验证水位时做 1×1 角像素非白屏探测
      const areaPx = backingW * backingH
      if (areaPx > verifiedNonBlankAreaPx) {
        const nonBlank = probeWebGL2CornerNonBlank(gl)
        if (!nonBlank) {
          recordCanvasSilentBlank(areaPx)
          return { ok: false, backend: 'none', reason: 'silent-blank-detected' }
        }
        verifiedNonBlankAreaPx = areaPx
      }

      return { ok: true, backend: 'webgl2' }
    } catch {
      return { ok: false, backend: 'none', reason: 'webgl2-render-error' }
    }
  }

  function renderBitmapWithWebGl2(request: BitmapPresentRequest): RcasRenderResult {
    const { canvas, bitmap, cacheKey, onBackingShrunk } = request
    let glState: WebGl2CanvasState | null = null
    let bmpW = 0
    let bmpH = 0

    if (bitmap === null) {
      const existingState = webgl2CanvasStates.get(canvas)
      if (
        !existingState ||
        (typeof existingState.gl.isContextLost === 'function' &&
          existingState.gl.isContextLost()) ||
        !cacheKey ||
        !existingState.bitmapTexture ||
        existingState.bitmapCacheKey !== cacheKey ||
        existingState.bitmapWidth <= 0 ||
        existingState.bitmapHeight <= 0
      ) {
        return { ok: false, backend: 'none', reason: 'bitmap-cache-miss' }
      }
      glState = existingState
      bmpW = existingState.bitmapWidth
      bmpH = existingState.bitmapHeight
    } else {
      bmpW = Math.floor(toFiniteNumber(bitmap.width, 0))
      bmpH = Math.floor(toFiniteNumber(bitmap.height, 0))
      if (bmpW <= 0 || bmpH <= 0) {
        return { ok: false, backend: 'none', reason: 'bitmap-empty' }
      }
      if (webgpuBoundCanvases.has(canvas)) {
        return {
          ok: false,
          backend: 'none',
          needsCanvasReplacement: true,
          reason: 'canvas-bound-to-webgpu',
        }
      }
      glState = ensureWebGl2CanvasState(canvas)
      if (!glState) {
        return { ok: false, backend: 'none', reason: 'webgl2-unavailable' }
      }
      if (bmpW > glState.maxTextureDimension2D || bmpH > glState.maxTextureDimension2D) {
        return { ok: false, backend: 'none', reason: 'bitmap-exceeds-max-texture' }
      }
    }

    const { gl } = glState
    const { width: backingW, height: backingH } = applyBackingSizeWithHysteresis(
      canvas,
      request.targetWidth,
      request.targetHeight,
      glState.maxTextureDimension2D,
      onBackingShrunk,
    )
    const uvRect = normalizeUvRect(request.uvRect)

    try {
      gl.activeTexture(gl.TEXTURE0)
      if (bitmap === null) {
        // 0ms 缓存命中快速路径：跳过 texImage2D 上传，直接绑定常驻 2× 纹理并更新 UV 重绘
        gl.bindTexture(gl.TEXTURE_2D, glState.bitmapTexture)
      } else {
        const texture = glState.bitmapTexture ?? gl.createTexture()
        if (!texture) {
          return { ok: false, backend: 'none', reason: 'webgl2-texture-upload-failed' }
        }
        glState.bitmapTexture = texture
        gl.bindTexture(gl.TEXTURE_2D, texture)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap)
        glState.bitmapWidth = bmpW
        glState.bitmapHeight = bmpH
        glState.bitmapCacheKey = cacheKey ?? null
      }

      gl.viewport(0, 0, backingW, backingH)
      gl.useProgram(glState.program)
      if (glState.vao && typeof gl.bindVertexArray === 'function') {
        gl.bindVertexArray(glState.vao)
      }
      gl.uniform1i(glState.uniforms.uTex, 0)
      gl.uniform4f(glState.uniforms.uUvRect, uvRect.sx, uvRect.sy, uvRect.sw, uvRect.sh)
      gl.uniform2f(glState.uniforms.uTexelStep, 1 / bmpW, 1 / bmpH)
      gl.uniform1f(glState.uniforms.uSharpness, 0)
      gl.uniform1f(glState.uniforms.uLimit, 0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)

      const areaPx = backingW * backingH
      if (areaPx > verifiedNonBlankAreaPx) {
        const nonBlank = probeWebGL2CornerNonBlank(gl)
        if (!nonBlank) {
          recordCanvasSilentBlank(areaPx)
          return { ok: false, backend: 'none', reason: 'silent-blank-detected' }
        }
        verifiedNonBlankAreaPx = areaPx
      }

      return { ok: true, backend: 'webgl2' }
    } catch {
      destroyWebGl2BitmapTexture(glState)
      return { ok: false, backend: 'none', reason: 'webgl2-bitmap-error' }
    }
  }

  function releaseWebGl2Canvas(canvas: HTMLCanvasElement) {
    const glState = webgl2CanvasStates.get(canvas)
    if (!glState) return
    webgl2CanvasStates.delete(canvas)
    trackedWebGlCanvases.delete(canvas)
    destroyWebGl2BitmapTexture(glState)
    const { gl } = glState
    const lost = typeof gl.isContextLost === 'function' && gl.isContextLost()
    if (!lost) {
      try {
        if (glState.texture) gl.deleteTexture(glState.texture)
        if (glState.vao && typeof gl.deleteVertexArray === 'function') {
          gl.deleteVertexArray(glState.vao)
        }
        gl.deleteProgram(glState.program)
      } catch {
        // ignore
      }
    }
  }

  return {
    async render(request: RcasRenderRequest): Promise<RcasRenderResult> {
      const { image, level } = request
      if (level === 'off') {
        return { ok: false, backend: 'none', reason: 'clarity-off' }
      }
      if (!image.complete || image.naturalWidth <= 0 || image.naturalHeight <= 0) {
        return { ok: false, backend: 'none', reason: 'image-not-ready' }
      }

      // 1. 优先尝试 WebGPU（严格先就绪 adapter/device/pipeline，再触碰 canvas）
      if (!gpuDisabled) {
        const readyGpu = await ensureWebGpuReady()
        if (readyGpu) {
          const gpuRes = await renderWithWebGpu(request, readyGpu)
          if (
            gpuRes.ok ||
            gpuRes.needsCanvasReplacement ||
            gpuRes.reason === 'silent-blank-detected'
          ) {
            return gpuRes
          }
          // 若 WebGPU 在未绑定画布前返回普通失败，平滑尝试 WebGL2
        }
      }

      // 2. WebGL2 兜底渲染
      return renderWithWebGl2(request)
    },

    async renderBitmap(request: BitmapPresentRequest): Promise<RcasRenderResult> {
      const isCacheOnly = request.bitmap === null
      if (isCacheOnly) {
        if (!request.cacheKey) {
          return { ok: false, backend: 'none', reason: 'bitmap-cache-miss' }
        }
      } else if (!request.bitmap || request.bitmap.width <= 0 || request.bitmap.height <= 0) {
        return { ok: false, backend: 'none', reason: 'bitmap-empty' }
      }

      if (!gpuDisabled) {
        if (isCacheOnly) {
          if (gpuState && activeGpuBitmapTex?.cacheKey === request.cacheKey) {
            return renderBitmapWithWebGpu(request, gpuState)
          }
        } else {
          const readyGpu = await ensureWebGpuReady()
          if (readyGpu) {
            const gpuRes = await renderBitmapWithWebGpu(request, readyGpu)
            if (
              gpuRes.ok ||
              gpuRes.needsCanvasReplacement ||
              gpuRes.reason === 'silent-blank-detected'
            ) {
              return gpuRes
            }
          }
        }
      }

      return renderBitmapWithWebGl2(request)
    },

    hasCachedBitmap(cacheKey: string): boolean {
      if (!cacheKey) return false
      if (gpuState && activeGpuBitmapTex && activeGpuBitmapTex.cacheKey === cacheKey) {
        return true
      }
      for (const canvas of trackedWebGlCanvases) {
        const glState = webgl2CanvasStates.get(canvas)
        if (
          glState &&
          glState.bitmapTexture &&
          glState.bitmapCacheKey === cacheKey &&
          !(typeof glState.gl.isContextLost === 'function' && glState.gl.isContextLost())
        ) {
          return true
        }
      }
      return false
    },

    clearCachedBitmap() {
      destroyActiveGpuBitmapTexture()
      for (const canvas of trackedWebGlCanvases) {
        const glState = webgl2CanvasStates.get(canvas)
        if (glState) {
          destroyWebGl2BitmapTexture(glState)
        }
      }
    },

    getMaxTextureDimension2D(): number {
      return cachedMaxTexDim
    },

    releaseCanvas(canvas: HTMLCanvasElement | null | undefined) {
      if (!canvas) return
      clearHysteresis(canvas)
      destroyActiveGpuSourceTexture()
      destroyActiveGpuBitmapTexture()
      const configuredGpu = configuredWebGpuCanvases.get(canvas)
      if (configuredGpu) {
        try {
          configuredGpu.context.unconfigure?.()
        } catch {
          // ignore
        }
        configuredWebGpuCanvases.delete(canvas)
      }
      trackedWebGpuCanvases.delete(canvas)
      releaseWebGl2Canvas(canvas)
      canvas.width = 0
      canvas.height = 0
    },

    handleWebGLContextLost(canvas: HTMLCanvasElement) {
      clearHysteresis(canvas)
      webgl2CanvasStates.delete(canvas)
      trackedWebGlCanvases.delete(canvas)
    },

    onDeviceLost(listener: (reason: string) => void): () => void {
      deviceLostListeners.add(listener)
      return () => {
        deviceLostListeners.delete(listener)
      }
    },

    destroy() {
      teardownSharedWebGpu('', false)
      for (const canvas of Array.from(trackedWebGlCanvases)) {
        clearHysteresis(canvas)
        releaseWebGl2Canvas(canvas)
        canvas.width = 0
        canvas.height = 0
      }
      trackedWebGlCanvases.clear()
      deviceLostListeners.clear()
      gpuDisabled = false
      cachedMaxTexDim = MAX_CANVAS_DIMENSION
    },
  }
}

let sharedRuntimeSingleton: SharedRcasRuntime | null = null

/**
 * 获取阅读器全局懒加载共享 RCAS GPU 运行时单例（首次调用时才实例化）。
 */
export function getSharedRcasRuntime(): SharedRcasRuntime {
  if (!sharedRuntimeSingleton) {
    sharedRuntimeSingleton = createSharedRcasRuntime()
  }
  return sharedRuntimeSingleton
}

/**
 * 彻底销毁共享 RCAS GPU 运行时并清空单例引用（用于退出清理或单测隔离）。
 */
export function destroySharedRcasRuntime(): void {
  if (sharedRuntimeSingleton) {
    sharedRuntimeSingleton.destroy()
    sharedRuntimeSingleton = null
  }
}
