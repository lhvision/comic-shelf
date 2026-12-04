/**
 * @file canvasProbe.ts
 * @description WICG HTML-in-Canvas（Chrome / Edge 157+ 正式规范 `<canvas content="drawable">`）
 * 与现代图形绘制原语能力探测工具。
 *
 * 浏览器基线说明（docs/JS_RADAR.md §3.6）：
 * - 正式版已取代早期 Chromium 155 实验旗 `#canvas-draw-element` 与 `<canvas layoutsubtree>` 草案；
 * - 仅 Chrome / Edge 157+ 支持，Safari / iOS 27.3+ 不支持，因此仅可用于未来海报导出或单画布特效的渐进增强探测，
 *   严禁用于文档流长列表卡片或替代双引擎阅读器核心管线。
 */

/**
 * 探测当前浏览器是否原生支持正式版 `<canvas content="drawable">` 属性（Chrome / Edge 157+）。
 */
export function isHtmlInCanvasSupported(): boolean {
  return typeof HTMLCanvasElement !== 'undefined' && 'content' in HTMLCanvasElement.prototype
}

/**
 * 探测当前浏览器是否原生支持 Canvas 2D `drawElementImage`。
 */
export function isDrawElementSupported(): boolean {
  if (typeof window === 'undefined') return false
  const ctxProto = window.CanvasRenderingContext2D?.prototype
  return Boolean(ctxProto && 'drawElementImage' in ctxProto)
}

/**
 * 探测当前浏览器是否原生支持 WebGL2 `texElementSubImage2D`。
 */
export function isWebGL2DrawElementSupported(): boolean {
  return (
    typeof WebGL2RenderingContext !== 'undefined' &&
    'texElementSubImage2D' in WebGL2RenderingContext.prototype
  )
}

/**
 * 探测当前浏览器是否原生支持 WebGPU `GPUQueue.drawElementImageToTexture`。
 */
export function isWebGpuDrawElementSupported(): boolean {
  return typeof GPUQueue !== 'undefined' && 'drawElementImageToTexture' in GPUQueue.prototype
}
