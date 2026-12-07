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
 * - 结合 HTML Popover API (popover="hint") 与 CSS Anchor Positioning
 * - 智能检测视口碰撞自适应纠正实际展示方位（actualSide）与箭头指向
 * - 支持 top / right / bottom / left 与 start / center / end 对齐
 * - 支持 hover / focus-within 唤起与无障碍 aria-describedby
 * - 零空闲开销架构：无 CSS `v-bind`（零 `useCssVars`）、惰性注册 `anchor-name`、仅展开时挂载 rAF 节流窗口监听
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
  'top start': 'top span-right',
  'top center': 'top',
  'top end': 'top span-left',
  'bottom start': 'bottom span-right',
  'bottom center': 'bottom',
  'bottom end': 'bottom span-left',
  'left start': 'left span-bottom',
  'left center': 'left',
  'left end': 'left span-top',
  'right start': 'right span-bottom',
  'right center': 'right',
  'right end': 'right span-top',
}

const uid = useId().replace(/[^a-zA-Z0-9_-]+/g, '')
const anchorName = `--tip-${uid}`
const tipId = `tip-${uid}`

const isVisible = ref(false)
const tipElement = useTemplateRef<HTMLElement>('tipElement')
const triggerElement = useTemplateRef<HTMLElement>('triggerElement')
const sideOverride = ref<'top' | 'right' | 'bottom' | 'left' | null>(null)
const alignOverride = ref<'start' | 'center' | 'end' | null>(null)

const actualSide = computed(() => sideOverride.value ?? props.side)
const actualAlign = computed(() => alignOverride.value ?? props.align)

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
    '--_tip-area': AREA_MAP[`${props.side} ${props.align}`] ?? 'top',
    '--_tip-justify': justifySelf,
    '--_tip-align': alignSelf,
  }
})

function updateActualSide() {
  const trigger = triggerElement.value
  const tip = tipElement.value
  if (!trigger || !tip) return
  const triggerRect = trigger.getBoundingClientRect()
  const tipRect = tip.getBoundingClientRect()

  if (tipRect.width === 0 && tipRect.height === 0) return

  if (props.side === 'top' || props.side === 'bottom') {
    sideOverride.value = tipRect.top >= triggerRect.top ? 'bottom' : 'top'

    // 横向对齐碰撞自适应：当浮层在视口边缘发生水平翻转（flip-inline）时，
    // 动态调整箭头方位（start/end），确保指示小三角始终精准对齐触发源！
    const triggerMidX = triggerRect.left + triggerRect.width / 2
    const tipMidX = tipRect.left + tipRect.width / 2
    const threshold = Math.max(16, tipRect.width * 0.15)

    if (triggerMidX > tipMidX + threshold) {
      alignOverride.value = 'end'
    } else if (triggerMidX < tipMidX - threshold) {
      alignOverride.value = 'start'
    } else {
      alignOverride.value = 'center'
    }
  } else if (props.side === 'left' || props.side === 'right') {
    sideOverride.value = tipRect.left >= triggerRect.left ? 'right' : 'left'
  }
}

function executeShow() {
  if (props.disabled) return
  isVisible.value = true
  try {
    if (tipElement.value && typeof tipElement.value.showPopover === 'function') {
      if (!tipElement.value.matches(':popover-open')) {
        tipElement.value.showPopover()
      }
    }
  } catch {
    // 忽略不支持或已展开情况
  }

  updateActualSide()
  nextTick(() => {
    if (props.lazy && tipElement.value && typeof tipElement.value.showPopover === 'function') {
      try {
        if (!tipElement.value.matches(':popover-open')) {
          tipElement.value.showPopover()
        }
      } catch {
        // 忽略不支持或已展开情况
      }
    }
    updateActualSide()
  })
}

function executeHide() {
  isVisible.value = false
  sideOverride.value = null
  alignOverride.value = null
  try {
    if (tipElement.value && typeof tipElement.value.hidePopover === 'function') {
      if (tipElement.value.matches(':popover-open')) {
        tipElement.value.hidePopover()
      }
    }
  } catch {
    // 忽略不支持或已收起情况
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

onBeforeUnmount(() => {
  cancelShow()
  cancelHide()
})

/* 性能铁律：仅在气泡真正可见时动态挂载 rAF 节流窗口监听器，休眠时 0 监听器开销 */
watch(isVisible, (val) => {
  if (!val) return
  let rafId: number | null = null
  const scheduleUpdate = () => {
    if (rafId !== null) return
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        rafId = null
        if (isVisible.value) updateActualSide()
      })
    } else if (isVisible.value) {
      updateActualSide()
    }
  }
  const stopScroll = useEventListener(window, 'scroll', scheduleUpdate, { passive: true })
  const stopResize = useEventListener(window, 'resize', scheduleUpdate, { passive: true })
  onWatcherCleanup(() => {
    stopScroll()
    stopResize()
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
      rafId = null
    }
  })
})

defineExpose({
  show,
  hide,
  isVisible,
})
</script>

<template>
  <span
    class="tooltip-wrapper"
    @mouseenter="show"
    @mouseleave="hide"
    @focusin="show"
    @focusout="hide"
  >
    <span
      ref="triggerElement"
      class="tooltip__trigger"
      :style="triggerStyle"
      :aria-describedby="disabled ? undefined : tipId"
      :interestfor="disabled ? undefined : tipId"
    >
      <slot />
    </span>

    <span
      v-if="isTipMounted"
      :id="tipId"
      ref="tipElement"
      popover="hint"
      role="tooltip"
      class="tooltip__tip anchored-arrow"
      :class="{
        'is-visible': isVisible,
        'has-arrow': arrow,
        [`side-${actualSide}`]: true,
        [`align-${actualAlign}`]: true,
      }"
      :style="tipStyle"
      :data-side="actualSide"
      :data-align="actualAlign"
      @mouseenter="onTipEnter"
      @mouseleave="onTipLeave"
      @click.stop
    >
      <div class="tooltip__content scrollbar-thin">
        <slot name="content">
          {{ tip }}
        </slot>
      </div>
    </span>
  </span>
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
  interest-delay: 100ms 150ms;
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
  position-area: var(--_tip-area, top);
  justify-self: var(--_tip-justify, anchor-center);
  align-self: var(--_tip-align, auto);
  position-try-fallbacks: flip-block, flip-inline;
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
  box-sizing: border-box;
  padding: var(--space-2) var(--space-3);
  max-height: var(--_tip-max-height, 16rem);
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: calc(var(--radius-2) - 1px);
}

/* 各方位默认位移动效 */
.tooltip__tip[data-side='top'] {
  translate: 0 -4px;
  margin-bottom: var(--space-1-5);
}
.tooltip__tip[data-side='bottom'] {
  translate: 0 4px;
  margin-top: var(--space-1-5);
}
.tooltip__tip[data-side='left'] {
  translate: -4px 0;
  margin-right: var(--space-1-5);
}
.tooltip__tip[data-side='right'] {
  translate: 4px 0;
  margin-left: var(--space-1-5);
}

/* 激活态（结合 JS is-visible、:popover-open 或原生 :interest-target，采用 :is 宽恕列表规避跨浏览器丢弃整条规则） */
:is(
  .tooltip__tip.is-visible,
  .tooltip__tip:popover-open,
  .tooltip__tip:interest-target,
  .tooltip-wrapper:focus-within .tooltip__tip
) {
  opacity: 1;
  visibility: visible;
  translate: 0 0;
  transition:
    opacity var(--duration-1) var(--ease-out),
    translate var(--duration-1) var(--ease-out),
    visibility var(--duration-1) step-start;
}

@media (hover: hover) {
  .tooltip-wrapper:hover .tooltip__tip {
    opacity: 1;
    visibility: visible;
    translate: 0 0;
    transition:
      opacity var(--duration-1) var(--ease-out),
      translate var(--duration-1) var(--ease-out),
      visibility var(--duration-1) step-start;
  }
}

/* 现代 @starting-style 原生离散入场补间 */
@starting-style {
  :is(
    .tooltip__tip.is-visible,
    .tooltip__tip:popover-open,
    .tooltip__tip:interest-target,
    .tooltip-wrapper:focus-within .tooltip__tip
  ) {
    opacity: 0;
    visibility: hidden;
  }
  .tooltip__tip[data-side='top']:is(.is-visible, :popover-open, :interest-target) {
    translate: 0 -4px;
  }
  .tooltip__tip[data-side='bottom']:is(.is-visible, :popover-open, :interest-target) {
    translate: 0 4px;
  }
  .tooltip__tip[data-side='left']:is(.is-visible, :popover-open, :interest-target) {
    translate: -4px 0;
  }
  .tooltip__tip[data-side='right']:is(.is-visible, :popover-open, :interest-target) {
    translate: 4px 0;
  }
}

/* 锚点容器查询：视口碰撞翻转时自适应反转悬停安全桥（小三角由 .anchored-arrow 统一管理） */
@container anchored (fallback: flip-block) {
  .tooltip__tip[data-side='top']::after {
    bottom: auto;
    top: calc(-1 * var(--space-2));
  }

  .tooltip__tip[data-side='bottom']::after {
    top: auto;
    bottom: calc(-1 * var(--space-2));
  }
}

@container anchored (fallback: flip-inline) {
  .tooltip__tip[data-side='left']::after {
    right: auto;
    left: calc(-1 * var(--space-2));
  }

  .tooltip__tip[data-side='right']::after {
    left: auto;
    right: calc(-1 * var(--space-2));
  }
}

/* 悬停安全桥（Hover Bridge）：透明扩展触控区，连接触发元素与气泡，防止跨空隙时失焦 */
.tooltip__tip::after {
  content: '';
  position: absolute;
  pointer-events: auto;
}

.tooltip__tip[data-side='top']::after {
  left: 0;
  right: 0;
  bottom: calc(-1 * var(--space-2));
  height: var(--space-2);
}

.tooltip__tip[data-side='bottom']::after {
  left: 0;
  right: 0;
  top: calc(-1 * var(--space-2));
  height: var(--space-2);
}

.tooltip__tip[data-side='left']::after {
  top: 0;
  bottom: 0;
  right: calc(-1 * var(--space-2));
  width: var(--space-2);
}

.tooltip__tip[data-side='right']::after {
  top: 0;
  bottom: 0;
  left: calc(-1 * var(--space-2));
  width: var(--space-2);
}

@media (prefers-reduced-motion: reduce) {
  .tooltip__tip {
    transition: none;
    translate: 0 0 !important;
  }
}
</style>
