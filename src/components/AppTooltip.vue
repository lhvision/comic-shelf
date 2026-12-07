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
 * - 结合 HTML Popover API (`popover="hint"`) 与逻辑关键字 CSS Anchor Positioning
 * - 纯 CSS `@container anchored(fallback: ...)` 驱动视口碰撞翻转与小三角/悬停安全桥自适应（零 JS 滚动重排）
 * - 支持 top / right / bottom / left 与 start / center / end 对齐
 * - 支持 hover / focus-within 唤起、Escape 关闭（WCAG 1.4.13）与挂载态 `aria-describedby`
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
    /** 延迟挂载：仅在激活时挂载 DOM，彻底消除页面大量 Tooltip 时的 DOM 节点开销（默认 true） */
    lazy?: boolean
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
  },
)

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
const tipElement = useTemplateRef<HTMLElement>('tipElement')

/** 仅在气泡实际挂载或显式非懒加载时绑定 anchor-name 与几何变量，消除大量空闲卡片的 CSS 锚点表膨胀 */
const isTipMounted = computed(() => !props.lazy || isVisible.value)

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

function showNativePopover() {
  const el = tipElement.value
  if (!el || typeof el.showPopover !== 'function') return
  try {
    if (!el.matches(':popover-open')) {
      el.showPopover()
    }
  } catch {
    // 忽略不支持或已展开情况
  }
}

function hideNativePopover() {
  const el = tipElement.value
  if (!el || typeof el.hidePopover !== 'function') return
  try {
    if (el.matches(':popover-open')) {
      el.hidePopover()
    }
  } catch {
    // 忽略不支持或已收起情况
  }
}

function executeShow() {
  if (props.disabled) return
  isVisible.value = true
  if (props.lazy) {
    nextTick(() => {
      if (!isVisible.value || props.disabled) return
      showNativePopover()
    })
    return
  }
  showNativePopover()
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
  cancelHide()
  cancelShow()
  showTimer = setTimeout(() => {
    showTimer = null
    executeShow()
  }, props.delay)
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

/* WCAG 1.4.13：仅在气泡展开时挂载 Escape 监听，兜底 Chrome/Android 139–150 popover="hint" 降级为 manual 无法原生 Esc 退出，休眠期 0 监听 */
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
    <div
      class="tooltip__trigger"
      :style="triggerStyle"
      :aria-describedby="!disabled && isTipMounted ? tipId : undefined"
    >
      <slot />
    </div>

    <div
      v-if="isTipMounted"
      :id="tipId"
      ref="tipElement"
      popover="hint"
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

  /* 进退场与离散动画 */
  opacity: 0;
  visibility: hidden;
  translate: 0 4px;
  transition:
    opacity var(--duration-1) var(--ease-out),
    translate var(--duration-1) var(--ease-out),
    visibility var(--duration-1) step-end,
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

/* 激活态（JS is-visible 与原生 :popover-open 统一驱动，确保 Escape 立即退场不受残留 hover/focus 阻塞） */
:is(.tooltip__tip.is-visible, .tooltip__tip:popover-open) {
  opacity: 1;
  visibility: visible;
  translate: 0 0;
  transition:
    opacity var(--duration-1) var(--ease-out),
    translate var(--duration-1) var(--ease-out),
    visibility var(--duration-1) step-start;
}

/* 现代 @starting-style 原生离散入场补间 */
@starting-style {
  :is(.tooltip__tip.is-visible, .tooltip__tip:popover-open) {
    opacity: 0;
    visibility: hidden;
  }
  .tooltip__tip[data-side='top']:is(.is-visible, :popover-open) {
    translate: 0 -4px;
  }
  .tooltip__tip[data-side='bottom']:is(.is-visible, :popover-open) {
    translate: 0 4px;
  }
  .tooltip__tip[data-side='left']:is(.is-visible, :popover-open) {
    translate: -4px 0;
  }
  .tooltip__tip[data-side='right']:is(.is-visible, :popover-open) {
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
