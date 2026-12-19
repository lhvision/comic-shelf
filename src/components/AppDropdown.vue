<script setup lang="ts" generic="T extends string | number">
import { computed, getCurrentInstance, ref, useId, useTemplateRef, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import AppPopover from '@/components/AppPopover.vue'
import { useDropdownNavigation } from '@/composables/useDropdownNavigation'
import {
  DEFAULT_RENDER_LIMIT,
  DEFAULT_SEARCH_THRESHOLD,
  useDropdownSearch,
} from '@/composables/useDropdownSearch'
import type { DropdownOption } from '@/types'

export type { DropdownOption }

const modelValue = defineModel<T | null>({ default: null })

const props = withDefaults(
  defineProps<{
    options: DropdownOption<T>[]
    placeholder?: string
    label?: string
    disabled?: boolean
    size?: 'sm' | 'md'
    side?: 'top' | 'bottom'
    align?: 'start' | 'end' | 'center'
    block?: boolean
    width?: string
    closeOnSelect?: boolean
    /** 显式控制是否为可选中模式；缺省时仅在绑定 v-model 或传入非空 modelValue 时启用 */
    selectable?: boolean
    ariaLabel?: string
    /** 外部可见标签元素 id，组合内部选中值 id 写入 aria-labelledby，避免 <label for> 吞掉当前选中项朗读 */
    ariaLabelledby?: string
    /** 绑定至默认触发器按钮的 id（保留 DOM 锚点，避免与 <label for> 联用触发 Light Dismiss 双重切换） */
    triggerId?: string
    /** 是否启用搜索过滤（默认关闭；开启后当选项数超过 searchThreshold 时展示搜索框） */
    searchable?: boolean
    /** 搜索框占位提示文案 */
    searchPlaceholder?: string
    /** 无匹配结果时的空状态文案 */
    emptyText?: string
    /** 展示搜索框的最小选项数阈值（默认 12） */
    searchThreshold?: number
    /** 单次最大渲染条数上限（默认 60；仅在 searchable 开启或显式传入时生效） */
    renderLimit?: number
    /** 可选自定义过滤函数（用于覆盖默认子串匹配，如精确话号置顶） */
    filterOptions?: (options: DropdownOption<T>[], query: string) => DropdownOption<T>[]
  }>(),
  {
    placeholder: '请选择',
    label: undefined,
    disabled: false,
    size: 'md',
    side: 'bottom',
    align: 'start',
    block: false,
    width: undefined,
    closeOnSelect: true,
    selectable: undefined,
    ariaLabel: '下拉菜单',
    ariaLabelledby: undefined,
    triggerId: undefined,
    searchable: false,
    searchPlaceholder: '搜索选项…',
    emptyText: '未找到匹配项',
    searchThreshold: DEFAULT_SEARCH_THRESHOLD,
    renderLimit: undefined,
    filterOptions: undefined,
  },
)

const emit = defineEmits<{
  change: [value: T]
  select: [option: DropdownOption<T>]
}>()

const instance = getCurrentInstance()
const hasModelBinding = (() => {
  const vnodeProps = instance?.vnode.props
  return Boolean(vnodeProps && ('onUpdate:modelValue' in vnodeProps || 'modelValue' in vnodeProps))
})()

const isSelectMode = computed(() => {
  if (props.selectable !== undefined) return props.selectable
  if (modelValue.value !== null && modelValue.value !== undefined) return true
  return hasModelBinding
})
const hasIcons = computed(() => props.options.some((opt) => !!opt.icon))

const selectedOption = computed(() => {
  if (!isSelectMode.value) return null
  return props.options.find((opt) => opt.key === modelValue.value) ?? null
})

const triggerText = computed(() => {
  if (isSelectMode.value && selectedOption.value) {
    return selectedOption.value.label
  }
  return props.label ?? props.placeholder
})

const isOpen = ref(false)
const popoverRef = useTemplateRef<InstanceType<typeof AppPopover>>('popoverRef')
const defaultTriggerEl = useTemplateRef<HTMLButtonElement>('defaultTriggerEl')
const panelRef = useTemplateRef<HTMLElement>('panelRef')
const searchInputEl = useTemplateRef<HTMLInputElement>('searchInputEl')
const uid = useId().replace(/[^a-zA-Z0-9_-]+/g, '')
const listboxId = `dropdown-list-${uid}`
const triggerValueId = `dropdown-value-${uid}`

const effectiveRenderLimit = computed(() => {
  if (props.renderLimit !== undefined) return props.renderLimit
  return props.searchable ? DEFAULT_RENDER_LIMIT : 0
})

const { searchQuery, showSearchInput, visibleOptions, hiddenCount, isTruncated, expandAll } =
  useDropdownSearch({
    options: () => props.options,
    selectedKey: () => modelValue.value,
    isOpen,
    searchable: () => props.searchable,
    searchThreshold: () => props.searchThreshold,
    renderLimit: effectiveRenderLimit,
    filterOptions: () => props.filterOptions,
  })

const useDeferredRendering = computed(() => visibleOptions.value.length > 24)

const triggerAriaLabelledby = computed(() =>
  props.ariaLabelledby ? `${props.ariaLabelledby} ${triggerValueId}` : undefined,
)

function getTriggerElement(): HTMLElement | null {
  if (defaultTriggerEl.value) return defaultTriggerEl.value
  const root = popoverRef.value?.$el as HTMLElement | undefined
  return (
    root?.querySelector<HTMLElement>(
      '.app-popover-trigger button:not([disabled]), .app-popover-trigger [tabindex]:not([tabindex="-1"])',
    ) ?? null
  )
}

function focusTrigger() {
  const trigger = getTriggerElement()
  if (!trigger || (trigger instanceof HTMLButtonElement && trigger.disabled)) return
  trigger.focus({ preventScroll: true })
}

function closeAndRestoreFocus(event?: KeyboardEvent) {
  if (event) {
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
  }
  isOpen.value = false
  focusTrigger()
}

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled && isOpen.value) {
      isOpen.value = false
    }
  },
)

const { activeIndex, activeOptionId, optionId, onTriggerKeydown, onSearchKeydown } =
  useDropdownNavigation({
    visibleOptions,
    selectedKey: () => modelValue.value,
    isOpen,
    disabled: () => props.disabled,
    showSearchInput,
    isTruncated,
    panelRef,
    searchInputEl,
    getRootElement: () => popoverRef.value?.$el as HTMLElement | undefined,
    optionIdPrefix: `dropdown-opt-${uid}`,
    onCloseAndRestoreFocus: closeAndRestoreFocus,
    onSelectOption: selectOption,
  })

function supportsTopLayerDiscreteExit(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('overlay', 'auto')
  )
}

function closePopoverImmediately() {
  if (typeof popoverRef.value?.closeImmediately === 'function') {
    popoverRef.value.closeImmediately()
  } else {
    isOpen.value = false
  }
}

function selectOption(option: DropdownOption<T>) {
  if (props.disabled || option.disabled || option.separator) return
  const activeBeforeEmit = typeof document !== 'undefined' ? document.activeElement : null
  const triggerEl = getTriggerElement()
  const shouldRestoreTriggerFocus = Boolean(
    activeBeforeEmit &&
    (panelRef.value?.contains(activeBeforeEmit) || triggerEl?.contains(activeBeforeEmit)),
  )
  // 渐进增强：仅当内核不支持 overlay 离散退场（如 Safari/iOS）时先瞬时清场退出 Top Layer，
  // 支持内核继续走平滑的离散退场动画
  const shouldPreDismissTopLayer = props.closeOnSelect && !supportsTopLayerDiscreteExit()
  if (shouldPreDismissTopLayer) {
    closePopoverImmediately()
  }
  const activeAfterClose = typeof document !== 'undefined' ? document.activeElement : null
  emit('select', option)
  if (isSelectMode.value) {
    modelValue.value = option.key
  }
  emit('change', option.key)
  if (props.closeOnSelect) {
    if (!shouldPreDismissTopLayer) {
      isOpen.value = false
    }
    if (shouldRestoreTriggerFocus) {
      const activeAfterEmit = typeof document !== 'undefined' ? document.activeElement : null
      if (activeAfterEmit === activeAfterClose || activeAfterEmit === activeBeforeEmit) {
        focusTrigger()
      }
    }
  }
}

function buildTriggerAttrs(commandProps?: { commandfor: string; command: string }) {
  return {
    ...(props.triggerId ? { id: props.triggerId } : {}),
    ...(!props.disabled && commandProps ? commandProps : {}),
    'aria-haspopup': isSelectMode.value ? ('listbox' as const) : ('menu' as const),
    'aria-expanded': isOpen.value,
    'aria-controls': listboxId,
    'aria-activedescendant':
      isOpen.value && !showSearchInput.value ? activeOptionId.value : undefined,
    ...(props.ariaLabelledby ? { 'aria-labelledby': props.ariaLabelledby } : {}),
    onKeydown: onTriggerKeydown,
  }
}
</script>

<template>
  <AppPopover
    ref="popoverRef"
    v-model:open="isOpen"
    :side="side"
    :align="align"
    :disabled="disabled"
    :width="width"
    class="app-dropdown-root"
    :class="{
      'is-block': block,
      'is-disabled': disabled,
      [`is-${size}`]: true,
    }"
  >
    <template #default="{ open, targetId, commandProps }">
      <slot
        name="trigger"
        :open="open"
        :selected="selectedOption"
        :label="triggerText"
        :target-id="targetId"
        :command-props="disabled ? undefined : commandProps"
        :trigger-attrs="buildTriggerAttrs(commandProps)"
      >
        <button
          :id="triggerId || undefined"
          ref="defaultTriggerEl"
          v-bind="disabled ? undefined : commandProps"
          class="dropdown-trigger btn"
          :class="{
            'is-open': open,
            [`btn-${size}`]: true,
          }"
          type="button"
          :aria-haspopup="isSelectMode ? 'listbox' : 'menu'"
          :aria-expanded="open"
          :aria-controls="listboxId"
          :aria-activedescendant="isOpen && !showSearchInput ? activeOptionId : undefined"
          :aria-labelledby="triggerAriaLabelledby"
          :disabled="disabled"
          :title="triggerText"
          @keydown="onTriggerKeydown"
        >
          <slot name="leading" :selected="selectedOption">
            <AppIcon
              v-if="selectedOption?.icon"
              :name="selectedOption.icon"
              :size="size === 'sm' ? 'xs' : 'sm'"
            />
          </slot>

          <span :id="triggerValueId" class="trigger-label truncate">{{ triggerText }}</span>

          <AppIcon class="chevron" name="chevron-down" size="xs" />
        </button>
      </slot>
    </template>

    <template #content>
      <div ref="panelRef" class="dropdown-menu-panel" tabindex="-1" @keydown="onTriggerKeydown">
        <div
          v-if="showSearchInput"
          class="dropdown-search-box sticky top-0 z-1 flex items-center gap-2 mb-1"
        >
          <AppIcon class="shrink-0 text-ink-2" name="search" size="xs" />
          <input
            ref="searchInputEl"
            v-model="searchQuery"
            class="dropdown-search-input flex-1 min-w-0 border-0 bg-transparent text-ink-0 text-sm outline-none"
            type="search"
            role="combobox"
            aria-autocomplete="list"
            :aria-expanded="isOpen"
            :aria-controls="listboxId"
            :aria-activedescendant="activeOptionId"
            :placeholder="searchPlaceholder"
            :aria-label="searchPlaceholder"
            autocomplete="off"
            @keydown="onSearchKeydown"
          />
        </div>

        <div
          :id="listboxId"
          class="dropdown-options-list flex flex-col gap-0.5"
          :class="{ 'is-deferred': useDeferredRendering }"
          :role="isSelectMode ? 'listbox' : 'menu'"
          :aria-label="ariaLabelledby ? undefined : ariaLabel"
          :aria-labelledby="ariaLabelledby || undefined"
        >
          <template v-for="(option, idx) in visibleOptions" :key="String(option.key)">
            <hr v-if="option.separator" class="dropdown-divider" aria-hidden="true" />
            <button
              v-else
              :id="optionId(idx)"
              type="button"
              :tabindex="showSearchInput ? -1 : undefined"
              :role="isSelectMode ? 'option' : 'menuitem'"
              class="dropdown-item"
              :class="{
                'is-active': idx === activeIndex,
                'is-selected': option.key === modelValue || option.checked === true,
                'is-danger': option.danger,
                'is-disabled': disabled || option.disabled,
              }"
              :data-active="idx === activeIndex"
              :aria-selected="
                isSelectMode ? option.key === modelValue || option.checked === true : undefined
              "
              :disabled="disabled || option.disabled"
              :title="option.hint ? `${option.label} (${option.hint})` : option.label"
              @click="selectOption(option)"
              @focus="!disabled && !option.disabled && (activeIndex = idx)"
              @mouseenter="!disabled && !option.disabled && (activeIndex = idx)"
            >
              <!-- 勾选指示器 / 图标（仅在选择模式或有图标时保留前导空间） -->
              <span v-if="isSelectMode || hasIcons" class="item-leading">
                <AppIcon
                  v-if="option.key === modelValue || option.checked === true"
                  class="item-check"
                  name="check"
                  size="sm"
                />
                <AppIcon v-else-if="option.icon" class="item-icon" :name="option.icon" size="sm" />
                <span v-else class="item-leading-placeholder" />
              </span>

              <span class="item-body">
                <span class="item-label truncate">{{ option.label }}</span>
                <small v-if="option.sub" class="item-sub truncate">{{ option.sub }}</small>
              </span>

              <small v-if="option.hint" class="item-hint">{{ option.hint }}</small>
            </button>
          </template>

          <p
            v-if="showSearchInput && visibleOptions.length === 0"
            class="dropdown-empty m-0 py-3 px-2 text-ink-2 text-xs text-center"
          >
            {{ emptyText }}
          </p>
        </div>

        <div
          v-if="isTruncated"
          class="dropdown-truncate-footer flex items-center justify-between gap-2 mt-1"
        >
          <span class="text-xs text-ink-2">
            还有 {{ hiddenCount }} 项未显示{{ showSearchInput ? '，可输入关键词筛选' : '' }}
          </span>
          <button
            type="button"
            class="dropdown-expand-btn shrink-0 border-0 bg-transparent text-accent text-xs font-semibold cursor-pointer"
            @click="expandAll"
          >
            展开全部
          </button>
        </div>
      </div>
    </template>
  </AppPopover>
</template>

<style scoped>
.app-dropdown-root {
  display: inline-flex;
}

.app-dropdown-root.is-block {
  display: flex;
  width: 100%;
  min-width: 0;
  max-width: 100%;
}

.app-dropdown-root.is-block :deep(.app-popover-trigger),
.app-dropdown-root.is-block .dropdown-trigger {
  width: 100%;
  min-width: 0;
  max-width: 100%;
}

.dropdown-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-2);
  background: --mix(var(--paper-0), 86%, var(--paper-1));
  color: var(--ink-0);
  font-size: var(--text-sm);
  font-family: var(--font-body);
  white-space: nowrap;
  user-select: none;
  cursor: pointer;
  box-sizing: border-box;
  transition:
    border-color var(--duration-1) var(--ease-out),
    background-color var(--duration-1) var(--ease-out),
    box-shadow var(--duration-1) var(--ease-out);
}

.dropdown-trigger:hover:not(:disabled) {
  border-color: var(--line-strong);
  background: var(--paper-0);
}

.dropdown-trigger:focus-visible,
.dropdown-trigger.is-open {
  border-color: var(--accent);
  background: var(--paper-0);
  box-shadow: 0 0 0 3px var(--accent-soft);
  outline: none;
}

.dropdown-trigger.btn-md {
  min-height: var(--control-md);
  padding: var(--space-2) var(--space-3-5) var(--space-2) var(--space-4);
}

.dropdown-trigger.btn-sm {
  min-height: var(--control-sm);
  padding: var(--space-1) var(--space-2-5) var(--space-1) var(--space-3);
  font-size: var(--text-xs);
}

.dropdown-trigger:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.trigger-label {
  flex: 1 1 auto;
  min-width: 0;
  text-align: left;
}

.chevron {
  flex: 0 0 auto;
  color: var(--ink-2);
  transition: transform var(--duration-2) var(--ease-out);
}

.dropdown-trigger.is-open .chevron {
  transform: rotate(180deg);
}

.dropdown-menu-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-0-5);
  min-width: min(10rem, 100%);
  max-width: 100%;
  outline: none;
}

.dropdown-search-box {
  padding: var(--space-1-5) var(--space-2-5);
  border: 1px solid var(--line);
  border-radius: var(--radius-1);
  background: var(--paper-0);
}

.dropdown-search-box:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.dropdown-search-input {
  font-family: var(--font-body);
}

.dropdown-search-input::placeholder {
  color: var(--ink-2);
}

.dropdown-options-list.is-deferred .dropdown-item:nth-child(n + 16) {
  content-visibility: auto;
  contain-intrinsic-size: auto none auto 2.35rem;
}

.dropdown-truncate-footer {
  padding: var(--space-1-5) var(--space-2) var(--space-0-5);
  border-top: 1px solid var(--line);
}

.dropdown-expand-btn {
  padding: var(--space-0-5) var(--space-1-5);
  border-radius: var(--radius-1);
  font-family: var(--font-body);
}

.dropdown-expand-btn:hover {
  background: var(--accent-soft);
}

.dropdown-expand-btn:active {
  background: --mix(var(--accent), 18%);
}

.dropdown-expand-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.dropdown-divider {
  border: 0;
  border-top: 1px solid var(--line);
  margin: var(--space-1) 0;
}

.dropdown-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-width: 0;
  max-width: 100%;
  padding: var(--space-2) var(--space-3);
  border: 0;
  border-radius: var(--radius-1);
  background: transparent;
  color: var(--ink-1);
  font-size: var(--text-sm);
  font-family: var(--font-body);
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  box-sizing: border-box;
  transition:
    background-color var(--duration-1) var(--ease-out),
    color var(--duration-1) var(--ease-out);
}

.dropdown-item:hover:not(:disabled),
.dropdown-item.is-active:not(:disabled) {
  background: var(--accent-soft);
  color: var(--accent-strong);
}

.dropdown-item.is-selected {
  color: var(--accent-strong);
  font-weight: 600;
}

.dropdown-item.is-danger {
  color: var(--danger);
}

.dropdown-item.is-danger:hover:not(:disabled),
.dropdown-item.is-danger.is-active:not(:disabled) {
  background: var(--danger-soft);
  color: var(--danger);
}

.dropdown-item:disabled,
.dropdown-item.is-disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.item-leading {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.15rem;
  height: 1.15rem;
  flex: 0 0 auto;
}

.item-check {
  color: var(--accent);
}

.item-icon {
  color: var(--ink-2);
  transition: color var(--duration-1) var(--ease-out);
}

.dropdown-item:hover:not(:disabled) .item-icon,
.dropdown-item.is-active:not(:disabled) .item-icon,
.dropdown-item.is-selected .item-icon,
.dropdown-item.is-danger .item-icon {
  color: currentColor;
}

.item-leading-placeholder {
  width: 1.15rem;
  height: 1.15rem;
  flex: 0 0 auto;
}

.item-body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.item-label,
.item-sub {
  min-width: 0;
  max-width: 100%;
}

.item-sub {
  font-size: var(--text-caption);
  font-family: var(--font-mono);
  color: var(--ink-2);
}

.item-hint {
  flex: 0 0 auto;
  font-size: var(--text-xs);
  font-family: var(--font-mono);
  color: var(--ink-2);
  margin-left: var(--space-2);
}

@media (prefers-reduced-motion: reduce) {
  .dropdown-trigger,
  .chevron,
  .dropdown-item {
    transition: none;
  }
}
</style>
