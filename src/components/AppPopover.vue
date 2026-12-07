<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onWatcherCleanup,
  ref,
  useId,
  useTemplateRef,
  watch,
} from 'vue'
import { onClickOutside, useEventListener, useTimeoutFn } from '@vueuse/core'

const HOVER_OPEN_DELAY_MS = 120
const HOVER_CLOSE_DELAY_MS = 150

/**
 * 现代通用弹出层组件（AppPopover）。
 * - 结合 HTML Popover API (popover="auto") 与 CSS Anchor Positioning
 * - 智能检测视口碰撞自适应纠正实际展示方位（actualSide）与小三角指向
 * - 享受原生 Top Layer 顶层层级（免受父级 overflow 截断与 z-index 冲突）
 * - 原生支持失焦自动关闭（Light Dismiss / Esc）
 * - 兼容 click、hover 与 manual 触发模式，非现代浏览器提供稳健回退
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
const anchorName = `--popover-${uid}`
const popoverId = `popover-${uid}`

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

const triggerStyle = { '--_pop-anchor': anchorName }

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
    '--_pop-anchor': anchorName,
    '--_pop-width': props.width || 'max-content',
    '--_pop-area': AREA_MAP[`${props.side} ${props.align}`] ?? 'bottom span-right',
    '--_pop-justify': justifySelf,
    '--_pop-align': alignSelf,
  }
})

const popoverEl = useTemplateRef<HTMLElement>('popoverEl')
const triggerEl = useTemplateRef<HTMLElement>('triggerEl')
const rootEl = useTemplateRef<HTMLElement>('rootEl')
const actualSide = ref<'top' | 'bottom' | 'left' | 'right'>(props.side)

watch(
  () => props.side,
  (val) => {
    actualSide.value = val
  },
)

function updateActualSide() {
  const trigger = triggerEl.value
  const panel = popoverEl.value
  if (!trigger || !panel) return
  const triggerRect = trigger.getBoundingClientRect()
  const panelRect = panel.getBoundingClientRect()

  if (panelRect.width === 0 && panelRect.height === 0) return

  if (props.side === 'top' || props.side === 'bottom') {
    if (panelRect.top >= triggerRect.top) {
      actualSide.value = 'bottom'
    } else {
      actualSide.value = 'top'
    }
  } else if (props.side === 'left' || props.side === 'right') {
    if (panelRect.left >= triggerRect.left) {
      actualSide.value = 'right'
    } else {
      actualSide.value = 'left'
    }
  }
}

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

function syncDomPopover(isOpen: boolean) {
  if (isOpen) {
    emit('open')
    nextTick(() => {
      try {
        if (popoverEl.value && typeof popoverEl.value.showPopover === 'function') {
          if (!popoverEl.value.matches(':popover-open')) {
            popoverEl.value.showPopover()
          }
        }
      } catch {
        // 忽略不支持
      }
      updateActualSide()
    })
  } else {
    emit('close')
    try {
      if (popoverEl.value && typeof popoverEl.value.hidePopover === 'function') {
        if (popoverEl.value.matches(':popover-open')) {
          popoverEl.value.hidePopover()
        }
      }
    } catch {
      // 忽略不支持
    }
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

// 响应 open 变化，统一由单一真理源驱动 DOM 弹出层并挂载 rAF 节流窗口监听器（休眠期 0 监听器）
watch(open, (val) => {
  syncDomPopover(val)
  if (val) {
    let rafId: number | null = null
    const scheduleUpdate = () => {
      if (rafId !== null) return
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(() => {
          rafId = null
          if (open.value) updateActualSide()
        })
      } else if (open.value) {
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
  }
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

// 非原生 Popover 降级时的外部点击关闭
onClickOutside(rootEl, (event) => {
  // 如果原生 Popover 已在工作，由原生处理；否则通过 VueUse 兜底关闭
  if (popoverEl.value && typeof popoverEl.value.showPopover === 'function') return
  if (open.value && !triggerEl.value?.contains(event.target as Node)) {
    closePopover()
  }
})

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
  // 若浏览器原生支持 Invoker Commands API 且触发源包含 commandfor，由浏览器原生处理，避免双重 toggle 冲突
  if (
    invokerBtn &&
    typeof HTMLButtonElement !== 'undefined' &&
    'commandForElement' in HTMLButtonElement.prototype
  ) {
    return
  }
  toggle()
}

defineExpose({
  open: openPopover,
  close: closePopover,
  toggle,
  isOpen: open,
})
</script>

<template>
  <div
    ref="rootEl"
    class="app-popover-root"
    :class="{ 'is-disabled': disabled }"
    @mouseenter="onMouseEnter"
    @mouseleave="onMouseLeave"
  >
    <div ref="triggerEl" class="app-popover-trigger" :style="triggerStyle" @click="onTriggerClick">
      <slot
        :open="open"
        :toggle="toggle"
        :close="closePopover"
        :target-id="popoverId"
        :anchor-name="anchorName"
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
        [`side-${actualSide}`]: true,
        [`align-${align}`]: true,
      }"
      :style="panelStyle"
      :data-side="actualSide"
    >
      <slot name="content" :close="closePopover" />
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
  anchor-name: var(--_pop-anchor);
}

.app-popover-panel {
  /* 重置原生 popover 默认样式 */
  margin: 0;
  inset: auto;
  padding: var(--space-2);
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
  overflow-y: auto;
  overscroll-behavior: contain;
  box-sizing: border-box;

  /* CSS Anchor 定位与顶层 */
  position: fixed;
  position-anchor: var(--_pop-anchor);
  position-area: var(--_pop-area, bottom span-right);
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

  /* 进退场与微动效 */
  opacity: 0;
  scale: 0.98;
  transition:
    opacity var(--duration-1) var(--ease-out),
    scale var(--duration-1) var(--ease-out),
    overlay var(--duration-1) var(--ease-out) allow-discrete,
    display var(--duration-1) var(--ease-out) allow-discrete;
}

/* 展开态 */
.app-popover-panel:popover-open,
.app-popover-panel.is-open {
  opacity: 1;
  scale: 1;
}

/* 现代 @starting-style 入场过渡 */
@starting-style {
  .app-popover-panel:popover-open,
  .app-popover-panel.is-open {
    opacity: 0;
    scale: 0.96;
  }
}

/* 针对不同方位的间距微调 */
.app-popover-panel[data-side='bottom'] {
  margin-top: var(--space-1-5);
}
.app-popover-panel[data-side='top'] {
  margin-bottom: var(--space-1-5);
}
.app-popover-panel[data-side='left'] {
  margin-right: var(--space-1-5);
}
.app-popover-panel[data-side='right'] {
  margin-left: var(--space-1-5);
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
