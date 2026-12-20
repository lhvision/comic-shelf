<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useEventListener, useScrollLock, useTimeoutFn } from '@vueuse/core'
import AmbientWatermark from '@/components/AmbientWatermark.vue'
import AppButton from '@/components/AppButton.vue'

/**
 * 通用对话框（Impeccable & HTML5 原生 <dialog> 顶层架构版）。
 * - 根容器采用原生 HTML <dialog> 元素，享受顶级 Top Layer 与原生无障碍焦点循环捕获；
 * - 坚守 <Teleport to="body">：原生 <dialog> 仅在渲染层提升至 Top Layer，但 DOM 树仍驻留于宿主分支。
 *   保留 Teleport 是为了彻底隔离宿主 CSS 继承污染（如局部字阶/变量）、阻断原生 DOM 点击事件向祖先冒泡击穿、
 *   并规避祖先 display: none 导致元素无法生成盒模型（Box Generation）的问题，两者正交互补；
 * - 严格采用 v-if="open" 与 <Transition>，确保关闭状态下物理脱离 DOM，绝不产生幽灵遮罩阻挡页面点击；
 * - 全功能 Props 契约：支持 closeOnBackdrop / closeOnEsc / showCloseButton / preventClose 精准控制交互自由度；
 * - 阻止关闭时触发轻量微弹提醒（triggerAttention），杜绝用户无感知迷茫；
 * - 视觉遮罩由内部 .modal-scrim 承接（::backdrop 设为透明），实现蒙层与面板 100% 同步平滑淡入淡出，彻底告别关闭黑屏闪退；
 * - 全部颜色/间距/圆角严格收敛于 tokens.css，无第三方 UI 库。
 */
const open = defineModel<boolean>('open', { default: false })

const props = withDefaults(
  defineProps<{
    title?: string
    /** 无障碍标签（当未提供 title 且未提供 #title 插槽时使用） */
    ariaLabel?: string
    /** 主题变体：paper（默认纸间典藏） | reader（阅读器暗室） */
    variant?: 'paper' | 'reader'
    /** 尺寸规格：sm (26rem) | md (34rem, 默认) | lg (42rem) | xl (54rem) */
    size?: 'sm' | 'md' | 'lg' | 'xl'
    /** 是否渲染暗印水印（默认 paper 下为 true，reader 下为 false） */
    watermark?: boolean
    /** 是否允许点击遮罩关闭（默认 true） */
    closeOnBackdrop?: boolean
    /** 是否允许按下 Escape 键关闭（默认 true） */
    closeOnEsc?: boolean
    /** 是否显示右上角关闭图标按钮（默认 true） */
    showCloseButton?: boolean
    /** 是否强制阻止关闭（如数据保存中、关键批处理中；开启后遮罩与 Esc 均禁用且关闭按钮隐去，默认 false） */
    preventClose?: boolean
  }>(),
  {
    title: '',
    ariaLabel: undefined,
    variant: 'paper',
    size: 'md',
    watermark: undefined,
    closeOnBackdrop: true,
    closeOnEsc: true,
    showCloseButton: true,
    preventClose: false,
  },
)

const emit = defineEmits<{
  cancel: []
}>()

const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
const titleId = `modal-title-${uid}`
const dialogId = `modal-dialog-${uid}`
const dialogEl = useTemplateRef<HTMLDialogElement>('dialogEl')
const panel = useTemplateRef<HTMLElement>('panel')
const isShaking = ref(false)
const previousActiveElement = shallowRef<HTMLElement | null>(null)

const { start: startShakeTimer } = useTimeoutFn(
  () => {
    isShaking.value = false
  },
  380,
  { immediate: false },
)

const showWatermark = computed(() => props.watermark ?? props.variant === 'paper')

const canCloseOnBackdrop = computed(() => !props.preventClose && props.closeOnBackdrop)
const canCloseOnEsc = computed(() => !props.preventClose && props.closeOnEsc)
const shouldShowCloseButton = computed(() => !props.preventClose && props.showCloseButton)

const closedByAttr = computed(() => {
  if (canCloseOnBackdrop.value && canCloseOnEsc.value) return 'any'
  if (canCloseOnEsc.value) return 'closerequest'
  return 'none'
})

const FOCUSABLE_SELECTOR =
  'button:not([disabled]):not([tabindex="-1"]), [href]:not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [contenteditable="true"]:not([tabindex="-1"]), summary, [tabindex]:not([tabindex="-1"])'

/** 原生 <dialog>.showModal() 成功启用时由浏览器托管焦点圈闭；回退环境（如 jsdom）保留手写回退 */
const nativeDialogActive = ref(false)

function getPanelFocusables(): HTMLElement[] {
  const el = panel.value
  if (!el) return []
  return Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (node) => node.offsetParent !== null || (node.checkVisibility ? node.checkVisibility() : true),
  )
}

const isLocked = useScrollLock(typeof document !== 'undefined' ? document.body : null)

function triggerAttention() {
  if (isShaking.value) return
  isShaking.value = true
  startShakeTimer()
}

function restoreFocus() {
  const target = previousActiveElement.value
  if (!target) return
  if (typeof document !== 'undefined' && document.body.contains(target)) {
    if (typeof target.focus === 'function') {
      target.focus()
    }
    // 仅在焦点真正恢复后清空引用，避免离场过渡期间模态仍处于 inert 导致引用过早丢失
    if (document.activeElement === target) {
      previousActiveElement.value = null
    }
    return
  }
  previousActiveElement.value = null
}

function requestClose() {
  if (!open.value) return
  open.value = false
  emit('cancel')
}

function handleBackdropAction() {
  if (!canCloseOnBackdrop.value) {
    triggerAttention()
    return
  }
  requestClose()
}

// 当 open 为 true 时，记录当前焦点并提升至 Top Layer
async function openDialog() {
  if (
    typeof document !== 'undefined' &&
    document.activeElement instanceof HTMLElement &&
    (!dialogEl.value || !dialogEl.value.contains(document.activeElement))
  ) {
    previousActiveElement.value = document.activeElement
  }
  await nextTick()
  const dialog = dialogEl.value
  if (!dialog) return
  let usedNativeShowModal = false
  if (!dialog.open) {
    if (typeof dialog.showModal === 'function') {
      try {
        dialog.showModal()
        usedNativeShowModal = true
      } catch {
        dialog.setAttribute('open', '')
      }
    } else {
      dialog.setAttribute('open', '')
    }
  } else {
    try {
      usedNativeShowModal = dialog.matches(':modal')
    } catch {
      usedNativeShowModal = false
    }
  }
  nativeDialogActive.value = usedNativeShowModal
  // 真实浏览器由 showModal() 原生完成初始焦点与焦点圈闭，避免重复查询布局；回退环境保留手动首焦
  if (usedNativeShowModal) return
  focusInitialControl()
}

function focusInitialControl() {
  const panelEl = panel.value
  if (!panelEl) return
  const autoTarget = panelEl.querySelector<HTMLElement>('[autofocus]:not([disabled])')
  autoTarget?.focus()
  if (autoTarget && document.activeElement === autoTarget) return
  getPanelFocusables()[0]?.focus()
}

watch(
  open,
  (isOpen) => {
    if (isOpen) {
      isLocked.value = true
      openDialog()
    } else {
      nativeDialogActive.value = false
      if (typeof document !== 'undefined') {
        const otherModals = document.querySelectorAll('dialog.modal-dialog[open]')
        const remaining = Array.from(otherModals).filter((m) => m !== dialogEl.value)
        if (remaining.length === 0) {
          isLocked.value = false
        }
      } else {
        isLocked.value = false
      }
    }
  },
  { immediate: true },
)

onUnmounted(() => {
  restoreFocus()
  if (typeof document !== 'undefined') {
    // 检查页面是否还有其他未关闭的模态对话框，避免嵌套弹窗过早解除 body 滚动锁定
    const otherModals = document.querySelectorAll('dialog.modal-dialog[open]')
    if (otherModals.length === 0) {
      isLocked.value = false
    }
  } else {
    isLocked.value = false
  }
})

const OPEN_POPOVER_SELECTOR = '[popover]:popover-open'
const OPEN_POPOVER_FALLBACK_SELECTOR = '[popover].is-open'

function hasOpenPopover(root: HTMLElement | null): boolean {
  if (!root) return false
  try {
    if (root.querySelector(OPEN_POPOVER_SELECTOR)) return true
  } catch {
    // jsdom 等不支持 :popover-open 伪类的测试环境忽略选择器异常
  }
  const supportsNativePopover =
    typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function'
  return !supportsNativePopover && Boolean(root.querySelector(OPEN_POPOVER_FALLBACK_SELECTOR))
}

// 原生 cancel 事件（如 ESC 键触发）
function onCancel(event: Event) {
  event.preventDefault()
  if (hasOpenPopover(dialogEl.value)) return
  if (!canCloseOnEsc.value) {
    triggerAttention()
    return
  }
  requestClose()
}

// 原生 toggle 事件（双向同步 Vue 状态与外部 commandfor 调用）
function onToggle(event: Event) {
  const toggleEvent = event as Event & { newState?: 'open' | 'closed' }
  if (toggleEvent.newState === 'closed' && open.value) {
    if (!canCloseOnEsc.value && !canCloseOnBackdrop.value) {
      triggerAttention()
      return
    }
    requestClose()
  } else if (toggleEvent.newState === 'open' && !open.value) {
    open.value = true
  }
}

// 原生 command 事件（响应 Invoker Commands API 的 command="close" 等指令）
function onCommand(event: Event) {
  const cmdEvent = event as Event & { command?: string }
  if (cmdEvent.command === 'close') {
    event.preventDefault()
    if (props.preventClose) {
      triggerAttention()
      return
    }
    requestClose()
  }
}

// 点击遮罩关闭兜底（兼顾内部 .modal-scrim 同步退场、Chrome 148-153 触控穿透 bug 425579196 与 jsdom 单测环境）
function onDialogClick(event: MouseEvent) {
  if (event.target === dialogEl.value) {
    handleBackdropAction()
  }
}

// 关键变动批处理中（preventClose=true）防误触刷新或关闭标签页；休眠期不注册监听以保护 bfcache
const beforeUnloadTarget = computed(() =>
  open.value && props.preventClose && typeof window !== 'undefined' ? window : null,
)
useEventListener(beforeUnloadTarget, 'beforeunload', (event: BeforeUnloadEvent) => {
  if (!open.value || !props.preventClose) return
  event.preventDefault()
  event.returnValue = ''
})

// 键盘 Escape 与焦点辅助监听（休眠期 0 全局监听，兼顾测试环境与无障碍焦点循环）
const keydownTarget = computed(() => (open.value && typeof window !== 'undefined' ? window : null))
useEventListener(keydownTarget, 'keydown', (event: KeyboardEvent) => {
  if (!open.value || !dialogEl.value?.isConnected) return
  if (event.key === 'Escape') {
    // 原生 showModal() 在允许 Esc 关闭时由浏览器分发 dialog cancel 事件；但 closedby="none"
    // 会禁用浏览器 close watcher（preventClose 或 closeOnEsc=false），此时仍需手动触发抖动提醒
    if (nativeDialogActive.value && canCloseOnEsc.value) return
    if (event.defaultPrevented || hasOpenPopover(dialogEl.value)) return
    event.preventDefault()
    if (!canCloseOnEsc.value) {
      triggerAttention()
      return
    }
    requestClose()
    return
  }
  if (event.key !== 'Tab') return
  // showModal() 成功启用时由原生 <dialog> 圈闭焦点，避免每次 Tab 触发 querySelectorAll 与布局读取
  if (nativeDialogActive.value) return
  const el = panel.value
  if (!el) return
  const focusables = getPanelFocusables()
  if (focusables.length === 0) return
  const first = focusables[0]!
  const last = focusables[focusables.length - 1]!
  const active = document.activeElement as HTMLElement | null

  if (!active || !el.contains(active)) {
    event.preventDefault()
    if (event.shiftKey) {
      last.focus()
    } else {
      first.focus()
    }
  } else if (event.shiftKey && active === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && active === last) {
    event.preventDefault()
    first.focus()
  }
})
</script>

<template>
  <Teleport to="body">
    <Transition name="modal" @after-leave="restoreFocus">
      <dialog
        v-if="open"
        :id="dialogId"
        ref="dialogEl"
        class="modal-root modal-dialog"
        :aria-labelledby="title || $slots.title ? titleId : undefined"
        :aria-label="!(title || $slots.title) ? ariaLabel || '对话框' : undefined"
        :closedby="closedByAttr"
        @cancel="onCancel"
        @click="onDialogClick"
        @toggle="onToggle"
        @command="onCommand"
        @submit.prevent
      >
        <div class="modal-scrim" aria-hidden="true" @click="handleBackdropAction" />
        <div
          ref="panel"
          class="modal-panel surface"
          :class="[`is-${variant}`, `size-${size}`, { 'is-shaking': isShaking }]"
          role="document"
        >
          <AmbientWatermark v-if="showWatermark" variant="modal" />

          <header class="modal-head">
            <h2 :id="titleId">
              <slot name="title">{{ title }}</slot>
            </h2>
            <AppButton
              v-if="shouldShowCloseButton"
              class="modal-close"
              shape="circle"
              variant="ghost"
              size="md"
              icon="close"
              aria-label="关闭"
              title="关闭"
              :commandfor="dialogId"
              command="close"
              @click="requestClose"
            />
          </header>

          <div class="modal-body">
            <slot
              :close="requestClose"
              :dialog-id="dialogId"
              :close-command="{ commandfor: dialogId, command: 'close' }"
            />
          </div>

          <footer v-if="$slots.footer" class="modal-foot">
            <slot
              name="footer"
              :close="requestClose"
              :dialog-id="dialogId"
              :close-command="{ commandfor: dialogId, command: 'close' }"
            />
          </footer>
        </div>
      </dialog>
    </Transition>
  </Teleport>
</template>

<style scoped>
dialog:not([open]) {
  display: none !important;
}

.modal-root {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: grid;
  place-items: center;
  padding: var(--space-5);
  margin: 0;
  width: 100%;
  height: 100dvh;
  max-width: none;
  max-height: none;
  border: none;
  background: transparent;
  box-sizing: border-box;
  overflow: hidden;
  overscroll-behavior: contain;
  outline: none;
}

/* 原生 ::backdrop 在 Top Layer 维持透明，确保全屏遮罩动画与 Vue Transition 绝对同频，彻底消除黑屏闪退；
   同步声明 overflow: hidden + overscroll-behavior: contain，由 Chromium 148+ / Samsung 31.0+ 原生阻断底层滚动穿透 */
.modal-root::backdrop {
  background: transparent;
  overflow: hidden;
  overscroll-behavior: contain;
}

/* 视觉与交互遮罩由内部 .modal-scrim 统一管理，天然享有 Vue <Transition> 的 opacity 进退场淡入淡出 */
.modal-scrim {
  position: absolute;
  inset: 0;
  background: var(--reader-scrim-strong);
  backdrop-filter: blur(4px);
}

.modal-panel {
  position: relative;
  z-index: 1;
  isolation: isolate;
  width: min(100%, 34rem);
  max-height: min(90dvh, 46rem);
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-3);
  box-shadow: var(--shadow-3);
  overflow: hidden;
  background: var(--paper-0);
}

/* 阻止关闭时的轻量微弹提醒 */
.modal-panel.is-shaking {
  animation: modal-shake 0.38s var(--ease-out);
}

@keyframes modal-shake {
  0%,
  100% {
    transform: scale(1) translateY(0);
  }
  20%,
  60% {
    transform: scale(1.015) translateY(-0.15rem);
  }
  40%,
  80% {
    transform: scale(0.995) translateY(0.1rem);
  }
}

/* 尺寸规格 */
.modal-panel.size-sm {
  width: min(100%, 26rem);
}

.modal-panel.size-md {
  width: min(100%, 34rem);
}

.modal-panel.size-lg {
  width: min(100%, 42rem);
}

.modal-panel.size-xl {
  width: min(100%, 54rem);
}

/* 主题变体：reader 暗室体系 */
.modal-panel.is-reader {
  background: var(--reader-bg);
  color: var(--reader-ink);
  border: 1px solid var(--reader-line);
}

.modal-panel.is-reader .modal-head {
  background: var(--reader-bg);
  border-bottom: 1px solid var(--reader-line-soft);
  color: var(--reader-ink);
}

.modal-panel.is-reader .modal-body {
  color: var(--reader-ink);
}

.modal-panel.is-reader .modal-foot {
  background: var(--reader-bg);
  border-top: 1px solid var(--reader-line-soft);
}

.modal-panel.is-reader .modal-close {
  background: var(--reader-surface-strong);
  border: 1px solid var(--reader-line);
  color: var(--reader-ink);
  box-shadow: none;
  backdrop-filter: none;
}

.modal-panel.is-reader .modal-close:hover {
  background: var(--reader-surface-hover);
  border-color: var(--reader-line-strong);
  color: var(--reader-ink);
}

.modal-panel.is-reader :deep(.btn-ghost) {
  --_btn-bg: transparent;
  --_btn-fg: var(--reader-ink);
  --_btn-border: var(--reader-line-strong);
}

@media (hover: hover) {
  .modal-panel.is-reader :deep(.btn-ghost:hover:not(:disabled):not(.is-disabled)) {
    --_btn-bg: var(--reader-surface-hover);
    --_btn-border: var(--reader-line);
    --_btn-fg: var(--reader-ink);
  }
}

/* 进退场分层动效：遮罩淡入淡出，面板弹入微降 */
.modal-enter-active {
  transition: opacity var(--duration-2) var(--ease-out);
}

.modal-leave-active {
  transition: opacity var(--duration-1) var(--ease-out);
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

.modal-enter-active .modal-panel {
  animation: modal-pop var(--duration-2) var(--ease-out);
}

.modal-leave-active .modal-panel {
  transition:
    transform var(--duration-1) var(--ease-out),
    opacity var(--duration-1) var(--ease-out);
  transform: scale(0.985) translateY(0.35rem);
  opacity: 0;
}

.modal-head,
.modal-body,
.modal-foot {
  position: relative;
  z-index: 1;
}

.modal-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-4) var(--space-5);
  border-bottom: 1px solid var(--line);
  background: var(--paper-0);
}

.modal-head h2 {
  font-size: var(--text-lg);
  line-height: var(--leading-tight);
}

.modal-close {
  flex: 0 0 auto;
}

.modal-body {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: var(--space-5);
  font-size: var(--text-sm);
  line-height: 1.7;
  color: var(--ink-1);
}

.modal-foot {
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-3);
  padding: var(--space-4) var(--space-5);
  border-top: 1px solid var(--line);
  background: var(--paper-0);
}

@keyframes modal-pop {
  from {
    opacity: 0;
    translate: 0 0.5rem;
    scale: 0.985;
  }
}

@media (prefers-reduced-motion: reduce) {
  .modal-enter-active,
  .modal-leave-active,
  .modal-panel,
  .modal-panel.is-shaking {
    animation: none;
    transition: none;
  }
}

@media (width <= 480px) {
  .modal-root {
    align-items: end;
    padding: 0;
  }

  .modal-panel {
    width: 100%;
    max-height: 92dvh;
    border-radius: var(--radius-3) var(--radius-3) 0 0;
  }

  .modal-panel.is-reader {
    border-bottom: none;
    border-left: none;
    border-right: none;
  }

  .modal-foot {
    padding-bottom: max(var(--space-5), env(safe-area-inset-bottom));
  }
}
</style>
