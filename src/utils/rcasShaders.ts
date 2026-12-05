/**
 * @file rcasShaders.ts
 * @description 纸间画页清晰度增强（ADR 0042 Track B1）漫画专用防振铃 RCAS 着色器源码与参数预设。
 *
 * 采用 5-tap 防振铃 Catmull-Rom 立方上采样与 1 源纹素十字邻域局部 `[min, max]` 钳制自适应锐化
 * （辅以平坦区 8×8 DCT 噪点门限、孤立 1px 半调网点保护与细密 CJK 连续暗笔画受控墨色恢复），
 * 零外部权重，提供数学逐项等价的 WGSL（WebGPU）与 GLSL ES 3.00（WebGL2）双后端着色器。
 */

/** 画页清晰度 RCAS 档位（与 `useZoomClarity.ts` 对齐，避免循环依赖） */
export type RcasClarityLevel = 'off' | 'soft' | 'sharp'

/** 清晰度渲染后端类型 */
export type ClarityBackend = 'webgpu' | 'webgl2' | 'none'

/** 漫画专用防振铃细笔画暗部恢复上限（严格约束于 0.16 内，零白晕且避免半调网点结块） */
export const FSR_RCAS_LIMIT = 0.16

/** 三档清晰度锐化强度预设（off = 0，柔和 = 0.55，清晰 = 1.45；确保 关 < 柔和 < 清晰 视觉阶梯均衡分明） */
export const RCAS_SHARPNESS_PRESETS: Readonly<Record<RcasClarityLevel, number>> = {
  off: 0,
  soft: 0.55,
  sharp: 1.45,
}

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
  let texSize = vec2f(textureDimensions(uTex));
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
    textureSampleLevel(uTex, uSampler, vec2f(tc12.x, tc0.y), 0.0).rgb * wt0 +
    textureSampleLevel(uTex, uSampler, vec2f(tc0.x, tc12.y), 0.0).rgb * wt1 +
    textureSampleLevel(uTex, uSampler, vec2f(tc12.x, tc12.y), 0.0).rgb * wt2 +
    textureSampleLevel(uTex, uSampler, vec2f(tc3.x, tc12.y), 0.0).rgb * wt3 +
    textureSampleLevel(uTex, uSampler, vec2f(tc12.x, tc3.y), 0.0).rgb * wt4;

  return color / max(wt0 + wt1 + wt2 + wt3 + wt4, 1e-5);
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4f {
  let uv = u.uvRect.xy + in.uv * u.uvRect.zw;
  let texel = u.texelStep;
  let uvGrad = fwidth(uv);
  let rcasStep = max(texel, uvGrad);

  let e = textureSampleLevel(uTex, uSampler, uv, 0.0).rgb;
  let b = textureSampleLevel(uTex, uSampler, uv + vec2f(0.0, -rcasStep.y), 0.0).rgb;
  let h = textureSampleLevel(uTex, uSampler, uv + vec2f(0.0, rcasStep.y), 0.0).rgb;
  let d = textureSampleLevel(uTex, uSampler, uv + vec2f(-rcasStep.x, 0.0), 0.0).rgb;
  let f = textureSampleLevel(uTex, uSampler, uv + vec2f(rcasStep.x, 0.0), 0.0).rgb;

  let mn5 = min(min(min(b, d), min(f, h)), e);
  let mx5 = max(max(max(b, d), max(f, h)), e);

  let axisScale = min(texel.x / max(uvGrad.x, 1e-6), texel.y / max(uvGrad.y, 1e-6));
  let magWeight = smoothstep(0.65, 1.0, axisScale);
  let cubicWeight = clamp(u.sharpness * 1.15, 0.0, 1.0) * magWeight;
  var base = e;
  if (cubicWeight > 0.0) {
    let cubic = clamp(sampleCatmullRom5(uv, texel), mn5, mx5);
    base = mix(e, cubic, cubicWeight);
  }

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
  return vec4f(clamp(textureSampleLevel(uTex, uSampler, uv, 0.0).rgb, vec3f(0.0), vec3f(1.0)), 1.0);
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
  vec2 texSize = vec2(textureSize(uTex, 0));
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
    textureLod(uTex, vec2(tc12.x, tc0.y), 0.0).rgb * wt0 +
    textureLod(uTex, vec2(tc0.x, tc12.y), 0.0).rgb * wt1 +
    textureLod(uTex, vec2(tc12.x, tc12.y), 0.0).rgb * wt2 +
    textureLod(uTex, vec2(tc3.x, tc12.y), 0.0).rgb * wt3 +
    textureLod(uTex, vec2(tc12.x, tc3.y), 0.0).rgb * wt4;

  return color / max(wt0 + wt1 + wt2 + wt3 + wt4, 1e-5);
}

void main() {
  vec2 uv = uUvRect.xy + vUv * uUvRect.zw;
  if (uSharpness <= 0.0) {
    fragColor = vec4(clamp(textureLod(uTex, uv, 0.0).rgb, vec3(0.0), vec3(1.0)), 1.0);
    return;
  }
  vec2 texel = uTexelStep;
  vec2 uvGrad = fwidth(uv);
  vec2 rcasStep = max(texel, uvGrad);

  vec3 e = textureLod(uTex, uv, 0.0).rgb;
  vec3 b = textureLod(uTex, uv + vec2(0.0, -rcasStep.y), 0.0).rgb;
  vec3 h = textureLod(uTex, uv + vec2(0.0, rcasStep.y), 0.0).rgb;
  vec3 d = textureLod(uTex, uv + vec2(-rcasStep.x, 0.0), 0.0).rgb;
  vec3 f = textureLod(uTex, uv + vec2(rcasStep.x, 0.0), 0.0).rgb;

  vec3 mn5 = min(min(min(b, d), min(f, h)), e);
  vec3 mx5 = max(max(max(b, d), max(f, h)), e);

  float axisScale = min(texel.x / max(uvGrad.x, 1e-6), texel.y / max(uvGrad.y, 1e-6));
  float magWeight = smoothstep(0.65, 1.0, axisScale);
  float cubicWeight = clamp(uSharpness * 1.15, 0.0, 1.0) * magWeight;
  vec3 base = e;
  if (cubicWeight > 0.0) {
    vec3 cubic = clamp(sampleCatmullRom5(uv, texel), mn5, mx5);
    base = mix(e, cubic, cubicWeight);
  }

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
