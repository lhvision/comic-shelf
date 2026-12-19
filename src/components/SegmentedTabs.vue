<script setup lang="ts" generic="T extends string | number">
import { computed, nextTick, useId, useTemplateRef } from 'vue'

export interface TabItem<T = string | number> {
  key: T
  label: string
  sub?: string
  disabled?: boolean
}

const modelValue = defineModel<T>({ required: true })

const props = withDefaults(
  defineProps<{
    items: (TabItem<T> | string)[]
    size?: 'sm' | 'md' | 'lg'
    disabled?: boolean
    fullWidth?: boolean
    ariaLabel?: string
    /** 挂载时将初始焦点落到当前激活的 tab（供弹窗首焦使用） */
    autofocus?: boolean
  }>(),
  {
    size: 'md',
    disabled: false,
    fullWidth: false,
    ariaLabel: 'Tab 导航',
    autofocus: false,
  },
)

const emit = defineEmits<{
  change: [value: T]
}>()

const uid = useId().replace(/[^a-zA-Z0-9_-]+/g, '')
const activeAnchorName = `--tab-active-${uid}`
const tabsStyle = { '--_tab-anchor': activeAnchorName }
const tablistEl = useTemplateRef<HTMLElement>('tablistEl')

function normalizeItem(item: TabItem<T> | string): TabItem<T> {
  if (typeof item === 'string') {
    return { key: item as unknown as T, label: item }
  }
  return item
}

const normalizedItems = computed(() => props.items.map(normalizeItem))

function onSelect(key: T) {
  if (props.disabled || modelValue.value === key) return
  modelValue.value = key
  emit('change', key)
}

function findEnabledIndex(normItems: TabItem<T>[], startIdx: number, step: 1 | -1): number {
  const len = normItems.length
  for (let offset = 0; offset < len; offset++) {
    const idx = (startIdx + offset * step + len) % len
    if (!normItems[idx]?.disabled) return idx
  }
  return -1
}

function onKeydown(event: KeyboardEvent, index: number) {
  if (props.disabled) return
  const navTargets: Record<string, readonly [number, 1 | -1]> = {
    ArrowRight: [index + 1, 1],
    ArrowLeft: [index - 1, -1],
    Home: [0, 1],
    End: [props.items.length - 1, -1],
  }
  const nav = Object.hasOwn(navTargets, event.key) ? navTargets[event.key] : undefined
  if (!nav) return

  event.preventDefault()
  const normItems = normalizedItems.value
  const targetIdx = findEnabledIndex(normItems, nav[0], nav[1])
  const targetItem = targetIdx >= 0 ? normItems[targetIdx] : undefined
  if (targetItem) {
    onSelect(targetItem.key)
    void nextTick(() => {
      const tabs = tablistEl.value?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
      tabs?.[targetIdx]?.focus()
    })
  }
}
</script>

<template>
  <div
    ref="tablistEl"
    class="segmented-tabs"
    :class="[
      `segmented-tabs--${size}`,
      {
        'is-full-width': fullWidth,
        'is-disabled': disabled,
      },
    ]"
    :style="tabsStyle"
    role="tablist"
    :aria-label="ariaLabel"
  >
    <button
      v-for="(item, idx) in normalizedItems"
      :key="String(item.key)"
      type="button"
      role="tab"
      :aria-selected="modelValue === item.key"
      :tabindex="modelValue === item.key ? 0 : -1"
      class="segmented-tab touch-target--y-after"
      :class="{ 'is-active': modelValue === item.key }"
      :style="modelValue === item.key ? { anchorName: activeAnchorName } : undefined"
      :disabled="disabled || item.disabled"
      :autofocus="autofocus && modelValue === item.key"
      @click="onSelect(item.key)"
      @keydown="(e) => onKeydown(e, idx)"
    >
      <span class="tab-label">{{ item.label }}</span>
      <span v-if="item.sub" class="tab-sub">
        {{ item.sub }}
      </span>
    </button>
  </div>
</template>

<style scoped>
.segmented-tabs {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1);
  max-width: 100%;
  padding: var(--space-1);
  border: 1px solid var(--line);
  border-radius: var(--radius-2);
  background: var(--paper-1);
  box-sizing: border-box;
  position: relative;
  isolation: isolate;
}

/* CSS Anchor 动态滑动胶囊指示器 */
.segmented-tabs::before {
  content: '';
  position: absolute;
  position-anchor: var(--_tab-anchor);
  left: anchor(left);
  top: anchor(top);
  width: anchor-size(width);
  height: anchor-size(height);
  background: var(--paper-0);
  border-radius: var(--radius-1);
  box-shadow: var(--shadow-1);
  transition: if(
    media(prefers-reduced-motion: reduce): none; else: left var(--duration-2) var(--ease-spring),
    top var(--duration-2) var(--ease-spring),
    width var(--duration-2) var(--ease-spring),
    height var(--duration-2) var(--ease-spring);
  );
  pointer-events: none;
  z-index: 0;
}

.segmented-tabs.is-full-width {
  display: flex;
  width: 100%;
}

.segmented-tabs.is-full-width .segmented-tab {
  flex: 1;
}

.segmented-tabs.is-disabled {
  opacity: 0.6;
  pointer-events: none;
}

.segmented-tab {
  --_focus-offset: 2px;
  --_focus-radius: var(--radius-1);
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1-5);
  border: 0;
  border-radius: var(--radius-1);
  background: transparent;
  color: var(--ink-1);
  cursor: pointer;
  transition:
    color var(--duration-1) var(--ease-out),
    background-color var(--duration-1) var(--ease-out);
  user-select: none;
  white-space: nowrap;
  box-sizing: border-box;
}

.segmented-tab:hover:not(.is-active):not(:disabled) {
  color: var(--ink-0);
  background: --mix(var(--paper-0), 50%);
}

.segmented-tab.is-active {
  color: var(--accent-strong);
  font-weight: 600;
}

.segmented-tab:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

/* Sizes */
.segmented-tabs--sm .segmented-tab {
  padding: var(--space-1-5) var(--space-3-5);
  font-size: var(--text-xs);
  line-height: 1.2;
}

.segmented-tabs--md .segmented-tab {
  padding: var(--space-2) var(--space-4);
  font-size: var(--text-xs);
  line-height: 1.3;
}

.segmented-tabs--lg .segmented-tab {
  padding: var(--space-2-5) var(--space-5);
  font-size: var(--text-sm);
  line-height: 1.4;
}

.tab-label {
  font-family: var(--font-body);
}

.tab-sub {
  font-family: var(--font-mono);
  font-size: var(--text-caption);
  color: var(--ink-2);
  transition: color var(--duration-1) var(--ease-out);
}

.segmented-tab.is-active .tab-sub {
  color: var(--accent);
}

@media (pointer: coarse) {
  .segmented-tabs {
    row-gap: var(--space-4);
  }
}
</style>
