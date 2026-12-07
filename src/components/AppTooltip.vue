<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onWatcherCleanup,
  ref,
  useId,
  useTemplateRef,
  watch,
} from 'vue'
import { useEventListener } from '@vueuse/core'

/**
 * 现代轻量气泡提示组件（Modern AppTooltip）。
 * - 结合 HTML Popover API (`popover="hint"`；Toggletip 在不支持 `hint` 的引擎降级为 `popover="auto"`) 与逻辑关键字 CSS Anchor Positioning
 * - 纯 CSS `@container anchored(fallback: ...)` 驱动视口碰撞翻转与小三角/悬停安全桥自适应（零 JS 滚动重排）
 * - 纯 `:popover-open` + `@starting-style` + `allow-discrete` 驱动 Top Layer 进退场过渡
 * - 支持 top / right / bottom / left 与 start / center / end 对齐
 * - 通过作用域插槽 `triggerAttrs` 将 `aria-describedby`（及 Toggletip 模式的 `popovertarget` / `aria-expanded`）直接绑定到可聚焦触发元素
 * - 零空闲开销架构：无 CSS `v-bind`（零 `useCssVars`）、惰性注册 `anchor-name`、仅展开时挂载 Escape 监听
 */
const props = withDefaults(
  defineProps<{
    tip?: string
    /** 浮动方位：top / right / bottom / left（默认 top） */
    side?: 'top' | 'right' | 'bottom' | 'left'
    /** 对齐方式：start / center / end（相对触发元素，默认 center） */
    align?: 'start' | 'center' | 'end'
    /** 浮层宽度 */
    width?: string
    /** 最大高度限制（如超长文本支持内部滚动，默认 16rem） */
    maxHeight?: string
    /** 显式禁用 */
    disabled?: boolean
    /** 是否显示指示小三角（默认 true） */
    arrow?: boolean
    /** 唤起延迟 (ms) */
    delay?: number
    /** 离开关闭缓冲延迟 (ms，默认 150ms) */
    hideDelay?: number
    /** 延迟挂载：仅在首次激活时挂载 DOM（首次打开后保留以完整播放 allow-discrete 退场过渡，默认 true） */
    lazy?: boolean
    /** Toggletip 模式：预挂载气泡并支持点击/触摸/Enter 触发，适用于信息图标按钮（默认 false） */
    toggletip?: boolean
  }>(),
  {
    tip: '',
    side: 'top',
    align: 'center',
    width: '15rem',
    maxHeight: '16rem',
    disabled: false,
    arrow: true,
    delay: 100,
    hideDelay: 150,
    lazy: true,
    toggletip: false,
  },
)

type PopoverElement = Omit<HTMLElement, 'showPopover' | 'hidePopover'> & {
  showPopover?: () => void
  hidePopover?: () => void
}

function detectPopoverHintSupport(): boolean {
  if (typeof document === 'undefined') return true
  const probe = document.createElement('div') as unknown as { popover?: string | null }
  if (typeof probe.popover !== 'string' && probe.popover !== null) return true
  probe.popover = 'hint'
  return probe.popover === 'hint'
}

const SUPPORTS_POPOVER_HINT = detectPopoverHintSupport()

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

const uid = useId().replace(/[^a-zA-Z0-9_-]+/g, '')
const anchorName = `--tip-${uid}`
const tipId = `tip-${uid}`

const isVisible = ref(false)
const hasOpenedOnce = ref(false)
const tipElement = useTemplateRef<HTMLElement>('tipElement')

/**
 * 首次激活前惰性跳过 DOM 与 anchor-name 挂载；
 * 首次真正打开后保留 DOM（hasOpenedOnce）以让 Top Layer allow-discrete 退场过渡正常播放；
 * Toggletip 模式始终预挂载，确保未交互前即可通过 aria-describedby 与 popovertarget 关联。
 */
const isTipMounted = computed(
  () => !props.lazy || props.toggletip || hasOpenedOnce.value || isVisible.value,
)

/** Toggletip 在不支持 popover="hint" 的引擎（Safari/iOS 27.3、Chrome 139–150）降级为 popover="auto"，确保触摸/点击外部原生 Light Dismiss */
const popoverMode = computed<'hint' | 'auto'>(() =>
  props.toggletip && !SUPPORTS_POPOVER_HINT ? 'auto' : 'hint',
)

const triggerAttrs = computed<Record<string, string | undefined>>(() => {
  if (props.disabled) return {}
  if (props.toggletip) {
    return {
      popovertarget: tipId,
      popovertargetaction: 'show',
      'aria-expanded': String(isVisible.value),
      'aria-controls': tipId,
      'aria-describedby': tipId,
    }
  }
  return {
    'aria-describedby': isTipMounted.value ? tipId : undefined,
  }
})

const triggerStyle = computed(() =>
  isTipMounted.value ? { '--_tip-anchor': anchorName } : undefined,
)

const tipStyle = computed(() => {
  const isVertical = props.side === 'top' || props.side === 'bottom'
  const justifySelf = isVertical
    ? props.align === 'start'
      ? 'start'
      : props.align === 'end'
        ? 'end'
        : 'anchor-center'
    : 'auto'
  const alignSelf = !isVertical
    ? props.align === 'start'
      ? 'start'
      : props.align === 'end'
        ? 'end'
        : 'anchor-center'
    : 'auto'

  return {
    '--_tip-anchor': anchorName,
    '--_tip-width': props.width,
    '--_tip-max-height': props.maxHeight,
    '--_tip-area': AREA_MAP[`${props.side} ${props.align}`] ?? 'block-start',
    '--_tip-justify': justifySelf,
    '--_tip-align': alignSelf,
  }
})

function isNativePopoverOpen(el: Pick<Element, 'matches'>): boolean {
  try {
    return el.matches(':popover-open')
  } catch {
    return false
  }
}

function showNativePopover() {
  const el: PopoverElement | null = tipElement.value
  if (!el || isNativePopoverOpen(el)) return
  try {
    el.showPopover?.()
  } catch {
    // 忽略已展开或非 Top Layer 环境（如 jsdom）异常
  }
}

function hideNativePopover() {
  const el: PopoverElement | null = tipElement.value
  if (!el || !isNativePopoverOpen(el)) return
  try {
    el.hidePopover?.()
  } catch {
    // 忽略已收起或非 Top Layer 环境（如 jsdom）异常
  }
}

function executeShow() {
  if (props.disabled) return
  isVisible.value = true
  if (isTipMounted.value && tipElement.value) {
    hasOpenedOnce.value = true
    showNativePopover()
    return
  }
  nextTick(() => {
    if (!isVisible.value || props.disabled) return
    hasOpenedOnce.value = true
    showNativePopover()
  })
}

function executeHide() {
  isVisible.value = false
  hideNativePopover()
}

function onNativeToggle(e: Event) {
  const toggleEvent = e as Event & { newState?: 'open' | 'closed' }
  if (toggleEvent.newState === 'closed' && isVisible.value) {
    cancelShow()
    cancelHide()
    isVisible.value = false
  } else if (toggleEvent.newState === 'open' && !props.disabled && !isVisible.value) {
    cancelHide()
    hasOpenedOnce.value = true
    isVisible.value = true
  }
}

let showTimer: ReturnType<typeof setTimeout> | null = null
let hideTimer: ReturnType<typeof setTimeout> | null = null

function cancelShow() {
  if (showTimer !== null) {
    clearTimeout(showTimer)
    showTimer = null
  }
}

function cancelHide() {
  if (hideTimer !== null) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
}

function show() {
  if (props.disabled) return
  cancelHide()
  cancelShow()
  showTimer = setTimeout(() => {
    showTimer = null
    executeShow()
  }, props.delay)
}

function onTriggerClick() {
  if (!props.toggletip || props.disabled) return
  cancelShow()
  cancelHide()
  executeShow()
}

function onTipEnter() {
  if (props.disabled) return
  cancelHide()
}

function onTipLeave() {
  hide()
}

function hide() {
  cancelShow()
  cancelHide()
  hideTimer = setTimeout(() => {
    hideTimer = null
    executeHide()
  }, props.hideDelay)
}

watch(
  () => props.disabled,
  (disabled) => {
    if (!disabled) return
    cancelShow()
    cancelHide()
    executeHide()
  },
)

/* WCAG 1.4.13：仅在气泡展开时挂载 Escape 监听，兜底 Safari/iOS 27.3 与 Chrome/Android 139–150 popover="hint" 降级为 manual 无法原生 Esc 退出，休眠期 0 监听 */
watch(isVisible, (visible) => {
  if (!visible) return
  const stopEscape = useEventListener(document, 'keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    cancelShow()
    cancelHide()
    executeHide()
  })
  onWatcherCleanup(() => {
    stopEscape()
  })
})

onBeforeUnmount(() => {
  cancelShow()
  cancelHide()
})

defineExpose({
  show,
  hide,
  isVisible,
})
</script>

<template>
  <div
    class="tooltip-wrapper"
    @mouseenter="show"
    @mouseleave="hide"
    @focusin="show"
    @focusout="hide"
  >
    <div class="tooltip__trigger" :style="triggerStyle" @click="onTriggerClick">
      <slot :trigger-attrs="triggerAttrs" :tip-id="tipId" :visible="isVisible" />
    </div>

    <div
      v-if="isTipMounted"
      :id="tipId"
      ref="tipElement"
      :popover="popoverMode"
      role="tooltip"
      class="tooltip__tip anchored-arrow"
      :class="{
        'is-visible': isVisible,
        'has-arrow': arrow,
        [`side-${side}`]: true,
        [`align-${align}`]: true,
      }"
      :style="tipStyle"
      :data-side="side"
      :data-align="align"
      @toggle="onNativeToggle"
      @mouseenter="onTipEnter"
      @mouseleave="onTipLeave"
      @click.stop
    >
      <div class="tooltip__content scrollbar-thin">
        <slot name="content">
          {{ tip }}
        </slot>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tooltip-wrapper {
  display: inline-flex;
  position: relative;
  vertical-align: middle;
}

.tooltip__trigger {
  display: inline-flex;
  align-items: center;
  anchor-name: var(--_tip-anchor, none);
}

.tooltip__tip {
  --_arrow-size: 0.5rem;
  --_arrow-offset: -0.3rem;
  --_arrow-inset: 0.85rem;
  /* 原生 Popover 样式重置与防幽灵滚动条 */
  margin: 0;
  inset: auto;
  overflow: visible;
  box-sizing: border-box;
  border: 1px solid var(--line-strong);
  padding: 0;
  border-radius: var(--radius-2);
  background: var(--paper-0);
  color: var(--ink-1);
  box-shadow: var(--shadow-2);
  font-size: var(--text-xs);
  font-family: var(--font-body);
  line-height: var(--leading-relaxed);
  text-align: left;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  pointer-events: auto;
  user-select: text;
  cursor: default;
  width: max-content;
  max-width: min(calc(100vw - 2rem), var(--_tip-width, 15rem));

  /* CSS Anchor 定位与顶层 */
  position: fixed;
  position-anchor: var(--_tip-anchor);
  position-area: var(--_tip-area, block-start);
  justify-self: var(--_tip-justify, anchor-center);
  align-self: var(--_tip-align, auto);
  position-try-fallbacks:
    flip-block,
    flip-inline,
    flip-block flip-inline;
  container-type: anchored;

  /* 进退场与离散动画（纯 :popover-open + Top Layer allow-discrete 驱动） */
  opacity: 0;
  translate: 0 4px;
  transition:
    opacity var(--duration-1) var(--ease-out),
    translate var(--duration-1) var(--ease-out),
    overlay var(--duration-1) var(--ease-out) allow-discrete,
    display var(--duration-1) var(--ease-out) allow-discrete;
}

.tooltip__content {
  position: relative;
  z-index: 1;
  box-sizing: border-box;
  padding: var(--space-2) var(--space-3);
  max-height: var(--_tip-max-height, 16rem);
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: calc(var(--radius-2) - 1px);
}

/* 各方位默认位移动效与逻辑边距（CSS Anchor 碰撞翻转时自动镜像对应逻辑边距） */
.tooltip__tip[data-side='top'] {
  translate: 0 -4px;
  margin-block-end: var(--space-1-5);
}
.tooltip__tip[data-side='bottom'] {
  translate: 0 4px;
  margin-block-start: var(--space-1-5);
}
.tooltip__tip[data-side='left'] {
  translate: -4px 0;
  margin-inline-end: var(--space-1-5);
}
.tooltip__tip[data-side='right'] {
  translate: 4px 0;
  margin-inline-start: var(--space-1-5);
}

/* 激活态（纯 :popover-open 驱动，避免 .is-visible 覆盖 Top Layer allow-discrete 退场过渡） */
.tooltip__tip:popover-open {
  opacity: 1;
  translate: 0 0;
}

/* 现代 @starting-style 原生离散入场补间 */
@starting-style {
  .tooltip__tip:popover-open {
    opacity: 0;
  }
  .tooltip__tip[data-side='top']:popover-open {
    translate: 0 -4px;
  }
  .tooltip__tip[data-side='bottom']:popover-open {
    translate: 0 4px;
  }
  .tooltip__tip[data-side='left']:popover-open {
    translate: -4px 0;
  }
  .tooltip__tip[data-side='right']:popover-open {
    translate: 4px 0;
  }
}

/* 悬停安全桥（Hover Bridge）：透明扩展触控区，置于 .tooltip__content 下层，连接触发元素与气泡防止跨空隙失焦 */
.tooltip__tip::after {
  content: '';
  position: absolute;
  z-index: -1;
  pointer-events: auto;
}

.tooltip__tip[data-side='top']::after {
  inset-inline: 0;
  inset-block-end: calc(-1 * var(--space-2));
  block-size: var(--space-2);
}

.tooltip__tip[data-side='bottom']::after {
  inset-inline: 0;
  inset-block-start: calc(-1 * var(--space-2));
  block-size: var(--space-2);
}

.tooltip__tip[data-side='left']::after {
  inset-block: 0;
  inset-inline-end: calc(-1 * var(--space-2));
  inline-size: var(--space-2);
}

.tooltip__tip[data-side='right']::after {
  inset-block: 0;
  inset-inline-start: calc(-1 * var(--space-2));
  inline-size: var(--space-2);
}

/* 锚点容器查询：视口碰撞翻转时自适应反转悬停安全桥（小三角由 main.css .anchored-arrow 统一管理） */
@container anchored((fallback: flip-block) or (fallback: flip-block flip-inline)) {
  .tooltip__tip[data-side='top']::after {
    inset-block-end: auto;
    inset-block-start: calc(-1 * var(--space-2));
  }

  .tooltip__tip[data-side='bottom']::after {
    inset-block-start: auto;
    inset-block-end: calc(-1 * var(--space-2));
  }
}

@container anchored((fallback: flip-inline) or (fallback: flip-block flip-inline)) {
  .tooltip__tip[data-side='left']::after {
    inset-inline-end: auto;
    inset-inline-start: calc(-1 * var(--space-2));
  }

  .tooltip__tip[data-side='right']::after {
    inset-inline-start: auto;
    inset-inline-end: calc(-1 * var(--space-2));
  }
}

/* 不支持 @container anchored 的引擎（Safari 27.3 / Chrome 139–142）：对称双向扩展安全桥（置于内容下层不拦截点击选字） */
@supports not (container-type: anchored) {
  .tooltip__tip[data-side='top']::after,
  .tooltip__tip[data-side='bottom']::after {
    inset-inline: 0;
    inset-block: calc(-1 * var(--space-2));
    block-size: auto;
  }

  .tooltip__tip[data-side='left']::after,
  .tooltip__tip[data-side='right']::after {
    inset-block: 0;
    inset-inline: calc(-1 * var(--space-2));
    inline-size: auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tooltip__tip {
    transition: none;
    translate: 0 0 !important;
  }
}
</style>
