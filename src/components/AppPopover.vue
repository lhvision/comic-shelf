<script setup lang="ts">
import { computed, nextTick, onMounted, useId, useTemplateRef, watch } from 'vue'
import { useEventListener, useTimeoutFn } from '@vueuse/core'

const HOVER_OPEN_DELAY_MS = 120
const HOVER_CLOSE_DELAY_MS = 150

/**
 * 现代通用弹出层组件（AppPopover）。
 * - 结合 HTML Popover API (`popover="auto"`) 与逻辑关键字 CSS Anchor Positioning
 * - 通过 `commandfor` / `showPopover({ source })` 隐式锚点绑定（无需手写 `anchor-name` / `position-anchor`）
 * - 纯 CSS `@container anchored(fallback: ...)` 驱动碰撞翻转与小三角指向自适应（零 JS 滚动重排）
 * - 纯 `:popover-open` + `@starting-style` + `allow-discrete` 驱动 Top Layer 进退场过渡
 * - 原生支持失焦自动关闭（Light Dismiss / Esc）
 */
const open = defineModel<boolean>('open', { default: false })

const props = withDefaults(
  defineProps<{
    /** 弹出方位：top / bottom / left / right（默认 bottom） */
    side?: 'top' | 'bottom' | 'left' | 'right'
    /** 对齐方式：start / center / end（默认 start） */
    align?: 'start' | 'center' | 'end'
    /** 触发方式：click / hover / manual（默认 click） */
    trigger?: 'click' | 'hover' | 'manual'
    /** 禁用状态 */
    disabled?: boolean
    /** 是否带指示箭头 */
    arrow?: boolean
    /** 宽度（可选，如 18rem） */
    width?: string
    /** 无障碍标签 */
    ariaLabel?: string
    /** 面板无障碍角色（默认由 ariaLabel 决定为 'region'） */
    role?: string
  }>(),
  {
    side: 'bottom',
    align: 'start',
    trigger: 'click',
    disabled: false,
    arrow: false,
    width: undefined,
    ariaLabel: '弹出面板',
    role: undefined,
  },
)

const emit = defineEmits<{
  open: []
  close: []
}>()

const uid = useId().replace(/[^a-zA-Z0-9_-]+/g, '')
const popoverId = `popover-${uid}`

type PopoverElement = Omit<HTMLElement, 'showPopover' | 'hidePopover'> & {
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

const panelStyle = computed(() => {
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
    '--_pop-width': props.width || 'max-content',
    '--_pop-area': AREA_MAP[`${props.side} ${props.align}`] ?? 'block-end span-inline-end',
    '--_pop-justify': justifySelf,
    '--_pop-align': alignSelf,
  }
})

const popoverEl = useTemplateRef<HTMLElement>('popoverEl')
const triggerEl = useTemplateRef<HTMLElement>('triggerEl')

const { start: scheduleOpen, stop: cancelOpen } = useTimeoutFn(openPopover, HOVER_OPEN_DELAY_MS, {
  immediate: false,
})
const { start: scheduleClose, stop: cancelClose } = useTimeoutFn(
  closePopover,
  HOVER_CLOSE_DELAY_MS,
  {
    immediate: false,
  },
)

function isNativePopoverOpen(el: Pick<Element, 'matches'>): boolean {
  try {
    return el.matches(':popover-open')
  } catch {
    return false
  }
}

function getAnchorSource(): HTMLElement | undefined {
  const trigger = triggerEl.value
  if (!trigger) return undefined
  return trigger.querySelector<HTMLElement>('[commandfor], button, a') ?? trigger
}

function showDomPopover(): void {
  const panel: PopoverElement | null = popoverEl.value
  if (!panel || isNativePopoverOpen(panel)) return
  try {
    const source = getAnchorSource()
    panel.showPopover?.(source ? { source } : undefined)
  } catch {
    // 忽略已展开或非 Top Layer 环境（如 jsdom）异常
  }
}

function hideDomPopover(): void {
  const panel: PopoverElement | null = popoverEl.value
  if (!panel || !isNativePopoverOpen(panel)) return
  try {
    panel.hidePopover?.()
  } catch {
    // 忽略已收起或非 Top Layer 环境（如 jsdom）异常
  }
}

function syncDomPopover(isOpen: boolean) {
  if (isOpen) {
    // 面板已挂载并接入文档时同步调用 showPopover，保证 @open 回调（如 focus / scrollIntoView）
    // 在面板进入 :popover-open（脱离 UA display: none）之后执行
    if (popoverEl.value?.isConnected) {
      showDomPopover()
      emit('open')
      return
    }
    void nextTick(() => {
      if (!open.value) return
      showDomPopover()
      emit('open')
    })
  } else {
    emit('close')
    hideDomPopover()
  }
}

function openPopover() {
  if (props.disabled || open.value) return
  open.value = true
}

function closePopover() {
  if (!open.value) return
  open.value = false
}

/** 选定菜单动作等需要立即让出 Top Layer 的场景：同步调用原生退场后再同步响应式状态 */
function closeImmediately() {
  hideDomPopover()
  if (open.value) {
    open.value = false
  }
}

function toggle() {
  if (props.disabled) return
  if (open.value) {
    closePopover()
  } else {
    openPopover()
  }
}

// 监听 popover 原生 toggle 事件（如用户点外部或按 Esc 原生触发）
function onNativeToggle(e: Event) {
  const toggleEvent = e as Event & { newState?: 'open' | 'closed' }
  const newState = toggleEvent.newState === 'open'
  if (newState !== open.value) {
    open.value = newState
  }
}

// 响应 open 变化，统一由单一真理源驱动 DOM 弹出层
watch(open, (val) => {
  syncDomPopover(val)
})

// Hover 模式交互
function onMouseEnter() {
  if (props.trigger !== 'hover' || props.disabled) return
  cancelClose()
  scheduleOpen()
}

function onMouseLeave() {
  if (props.trigger !== 'hover') return
  cancelOpen()
  scheduleClose()
}

// 原生 popover toggle 事件监听（VueUse 自动绑定与解绑）
useEventListener(popoverEl, 'toggle', onNativeToggle)

onMounted(() => {
  if (open.value) {
    syncDomPopover(true)
  }
})

function onTriggerClick(event: MouseEvent) {
  if (props.trigger !== 'click' || props.disabled) return
  const target = event.target as HTMLElement | null
  const invokerBtn = target?.closest?.('button[commandfor], [commandfor]')
  // Chrome 148+ / Safari 27.3+ 均原生支持 Invoker Commands；保留 commandForElement 探测仅用于无原生 commandfor 的 jsdom 单测环境
  if (invokerBtn && 'commandForElement' in HTMLButtonElement.prototype) {
    return
  }
  toggle()
}

defineExpose({
  open: openPopover,
  close: closePopover,
  closeImmediately,
  toggle,
  isOpen: open,
})
</script>

<template>
  <div
    class="app-popover-root"
    :class="{ 'is-disabled': disabled }"
    @mouseenter="onMouseEnter"
    @mouseleave="onMouseLeave"
  >
    <div ref="triggerEl" class="app-popover-trigger" @click="onTriggerClick">
      <slot
        :open="open"
        :toggle="toggle"
        :close="closePopover"
        :target-id="popoverId"
        :command-props="{ commandfor: popoverId, command: 'toggle-popover' }"
      />
    </div>

    <div
      :id="popoverId"
      ref="popoverEl"
      popover="auto"
      :role="role || (ariaLabel ? 'region' : undefined)"
      :aria-label="ariaLabel"
      class="app-popover-panel surface anchored-arrow"
      :class="{
        'is-open': open,
        'has-arrow': arrow,
        [`side-${side}`]: true,
        [`align-${align}`]: true,
      }"
      :style="panelStyle"
      :data-side="side"
    >
      <div class="app-popover-body scrollbar-thin">
        <slot name="content" :close="closePopover" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.app-popover-root {
  display: inline-flex;
  position: relative;
  vertical-align: middle;
}

.app-popover-trigger {
  display: inline-flex;
}

.app-popover-panel {
  /* 重置原生 popover 默认样式；外层保持 overflow: visible 以免裁切 ::before 指示小三角 */
  margin: 0;
  inset: auto;
  padding: 0;
  overflow: visible;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-2);
  background: var(--paper-0);
  color: var(--ink-0);
  box-shadow: var(--shadow-2);
  font-size: var(--text-sm);
  line-height: var(--leading-body);
  width: var(--_pop-width, max-content);
  max-width: min(calc(100vw - 2rem), 32rem);
  max-height: min(80dvh, 36rem);
  box-sizing: border-box;

  /* CSS Anchor 隐式锚点定位与顶层（由 commandfor / showPopover({ source }) 自动建立隐式锚点） */
  position: fixed;
  position-area: var(--_pop-area, block-end span-inline-end);
  justify-self: var(--_pop-justify, start);
  align-self: var(--_pop-align, auto);
  position-try-fallbacks:
    flip-block,
    flip-inline,
    flip-block flip-inline,
    --popover-fit-comfort,
    --popover-fit-comfort flip-block,
    --popover-fit-comfort flip-inline,
    --popover-fit-comfort flip-block flip-inline,
    --popover-fit-block,
    --popover-fit-block flip-block,
    --popover-fit-block flip-inline,
    --popover-fit-block flip-block flip-inline;
  container-type: anchored;

  /* 进退场与微动效：非展开态禁用指针命中防残留拦截；支持 overlay 的内核再渐进增强 Top Layer 离散退场 */
  pointer-events: none;
  opacity: 0;
  scale: 0.98;
  transition-property: opacity, scale;
  transition-duration: var(--duration-1);
  transition-timing-function: var(--ease-out);
}

@supports (overlay: auto) {
  .app-popover-panel {
    transition-property: opacity, scale, display, overlay;
    transition-behavior: allow-discrete;
  }
}

.app-popover-body {
  position: relative;
  z-index: 1;
  flex: 1 1 auto;
  min-height: 0;
  padding: var(--space-2);
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: calc(var(--radius-2) - 1px);
  background: var(--paper-0);
  box-sizing: border-box;
}

/* 展开态（纯 :popover-open 驱动，避免 .is-open 干扰 Top Layer overlay + allow-discrete 退场过渡） */
.app-popover-panel:popover-open {
  display: flex;
  flex-direction: column;
  pointer-events: auto;
  opacity: 1;
  scale: 1;
}

/* 现代 @starting-style 入场过渡 */
@starting-style {
  .app-popover-panel:popover-open {
    opacity: 0;
    scale: 0.96;
  }
}

/* 针对不同方位的逻辑间距微调（CSS Anchor 碰撞翻转时自动镜像对应逻辑边距） */
.app-popover-panel[data-side='bottom'] {
  margin-block-start: var(--space-1-5);
}
.app-popover-panel[data-side='top'] {
  margin-block-end: var(--space-1-5);
}
.app-popover-panel[data-side='left'] {
  margin-inline-end: var(--space-1-5);
}
.app-popover-panel[data-side='right'] {
  margin-inline-start: var(--space-1-5);
}

/* 当主方向与镜像翻转均放不下完整高度（如弹窗内百话章节下拉）时，先优先选择有舒适高度的一侧再压缩至 position-area 可用区间 */
@position-try --popover-fit-comfort {
  min-height: min(14rem, 40dvh);
  max-height: min(calc(100% - var(--space-4)), 80dvh, 36rem);
}

@position-try --popover-fit-block {
  max-height: min(calc(100% - var(--space-4)), 80dvh, 36rem);
}

@media (prefers-reduced-motion: reduce) {
  .app-popover-panel {
    transition: none;
    scale: 1 !important;
  }
}
</style>
