/**
 * @file floating.ts
 * @description 现代浮层（AppPopover / AppTooltip）共享的 Popover API 与 CSS Anchor Positioning 辅助工具。
 *
 * 统一托管 `position-area` 方位映射、对齐方式计算以及原生 `showPopover` / `hidePopover`
 * 的能力探测与异常降级，避免各浮层组件重复维护相同映射表和防御样板。
 */

export type FloatingSide = 'top' | 'bottom' | 'left' | 'right'
export type FloatingAlign = 'start' | 'center' | 'end'

/** 兼容 jsdom 等无原生 Popover API 环境的浮层面板元素类型 */
export type NativePopoverElement = Omit<HTMLElement, 'showPopover' | 'hidePopover'> & {
  showPopover?: (options?: { source?: HTMLElement }) => void
  hidePopover?: () => void
}

const AREA_MAP: Record<string, string> = {
  'top start': 'block-start span-inline-end',
  'top center': 'block-start',
  'top end': 'block-start span-inline-start',
  'bottom start': 'block-end span-inline-end',
  'bottom center': 'block-end',
  'bottom end': 'block-end span-inline-start',
  'left start': 'inline-start span-block-end',
  'left center': 'inline-start',
  'left end': 'inline-start span-block-start',
  'right start': 'inline-end span-block-end',
  'right center': 'inline-end',
  'right end': 'inline-end span-block-start',
}

/**
 * 将方位与对齐映射为 CSS Anchor Positioning 的 `position-area` 关键字。
 *
 * @param side 浮动方位。
 * @param align 沿边对齐方式。
 * @param fallback 未知组合时的默认方位。
 * @returns 对应 `position-area` 值。
 */
export function floatingArea(side: FloatingSide, align: FloatingAlign, fallback: string): string {
  return AREA_MAP[`${side} ${align}`] ?? fallback
}

/**
 * 计算锚点面板的 `justify-self` 与 `align-self` 对齐值。
 *
 * @param side 浮动方位。
 * @param align 沿边对齐方式。
 * @returns 面板用于 CSS 变量的对齐样式对象。
 */
export function floatingAlignmentStyle(
  side: FloatingSide,
  align: FloatingAlign,
): { justifySelf: string; alignSelf: string } {
  const isVertical = side === 'top' || side === 'bottom'
  const axisAlign = align === 'start' ? 'start' : align === 'end' ? 'end' : 'anchor-center'
  return {
    justifySelf: isVertical ? axisAlign : 'auto',
    alignSelf: isVertical ? 'auto' : axisAlign,
  }
}

/**
 * 安全检测元素是否处于原生 `:popover-open` 状态（不支持该伪类的环境返回 false）。
 *
 * @param el 待检测元素。
 * @returns 元素是否已由原生 Popover API 展开。
 */
export function isNativePopoverOpen(el: Pick<Element, 'matches'> | null | undefined): boolean {
  if (!el) return false
  try {
    return el.matches(':popover-open')
  } catch {
    return false
  }
}

/**
 * 调用原生 `showPopover()` 展开浮层，重复展开或非 Top Layer 环境（如 jsdom）静默降级。
 *
 * @param el 浮层面板元素。
 * @param options 可选锚点来源（用于隐式锚点绑定）。
 */
export function showNativePopover(
  el: NativePopoverElement | null | undefined,
  options?: { source?: HTMLElement },
): void {
  if (!el || isNativePopoverOpen(el)) return
  try {
    el.showPopover?.(options?.source ? { source: options.source } : undefined)
  } catch {
    // 忽略已展开或非 Top Layer 环境（如 jsdom）异常
  }
}

/**
 * 调用原生 `hidePopover()` 收起浮层，未展开或非 Top Layer 环境静默降级。
 *
 * @param el 浮层面板元素。
 */
export function hideNativePopover(el: NativePopoverElement | null | undefined): void {
  if (!el || !isNativePopoverOpen(el)) return
  try {
    el.hidePopover?.()
  } catch {
    // 忽略已收起或非 Top Layer 环境（如 jsdom）异常
  }
}
