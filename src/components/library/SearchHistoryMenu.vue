<script setup lang="ts">
/**
 * @file SearchHistoryMenu.vue
 * @description 搜索框最近搜索历史浮层。
 *
 * 核心特性：
 * 1. 当搜索框获得焦点且输入内容为空时展开，展示最近搜索关键词；
 * 2. 支持快捷指令印章徽记（如 〔 台词 〕、〔 作者 〕），一键复用对应检索模式；
 * 3. 严格遵循 WAI-ARIA Listbox 无障碍契约，支持键盘焦点导航与回车点选；
 * 4. 提供单条删除（×）与底部/顶部一键清空历史。
 */

import { nextTick, useTemplateRef, watch } from 'vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import type { SearchHistoryItem } from '@/composables/useSearchHistory'
import { AVAILABLE_COMMANDS } from '@/composables/useSearchCommands'

const focusedIndex = defineModel<number>('focusedIndex', { default: 0 })

const props = defineProps<{
  open: boolean
  history: SearchHistoryItem[]
}>()

const emit = defineEmits<{
  select: [item: SearchHistoryItem]
  remove: [id: string]
  clear: []
}>()

const menuListRef = useTemplateRef<HTMLElement>('menuListRef')

watch(focusedIndex, async (idx) => {
  if (idx === undefined || idx < 0) return
  await nextTick()
  const list = menuListRef.value
  if (!list) return
  const activeEl = list.querySelector<HTMLElement>(`#history-opt-${idx}`)
  if (activeEl && typeof activeEl.scrollIntoView === 'function') {
    activeEl.scrollIntoView({ block: 'nearest' })
  }
})

function getCommandLabel(cmdId?: string | null): string {
  if (!cmdId) return ''
  const found = AVAILABLE_COMMANDS.find((c) => c.id === cmdId)
  return found?.label || cmdId
}

function onMouseEnter(idx: number) {
  focusedIndex.value = idx
}

function onClickItem(item: SearchHistoryItem) {
  emit('select', item)
}
</script>

<template>
  <Transition name="fade-slide">
    <div
      v-if="props.open"
      class="history-menu-popover search-popover select-none"
      aria-label="搜索历史选单"
    >
      <div class="search-popover-head">
        <div class="flex items-center gap-1 text-ink-1">
          <AppIcon name="search" size="xs" class="text-accent" />
          <span class="header-title text-xs font-semibold tracking-[0.04em] text-ink-0">
            最近搜索
          </span>
        </div>
        <div class="flex items-center">
          <AppButton
            v-if="props.history.length > 0"
            variant="text"
            size="xs"
            icon="trash"
            tabindex="-1"
            class="clear-all-btn"
            aria-label="清空全部搜索历史"
            @mousedown.prevent
            @click.stop="emit('clear')"
          >
            清空
          </AppButton>
        </div>
      </div>

      <div
        id="search-history-menu"
        ref="menuListRef"
        class="menu-list max-h-[min(18rem,45dvh)] overflow-y-auto overscroll-contain py-1"
        role="listbox"
        aria-label="搜索历史列表"
      >
        <div
          v-for="(item, idx) in props.history"
          :id="`history-opt-${idx}`"
          :key="item.id"
          class="menu-item flex-between gap-2 py-2 px-3 cursor-pointer transition-colors hover:bg-paper-1"
          :class="{ 'is-focused': focusedIndex === idx, 'bg-paper-1': focusedIndex === idx }"
          role="option"
          :aria-selected="focusedIndex === idx"
          @mouseenter="onMouseEnter(idx)"
          @click="onClickItem(item)"
        >
          <div class="flex items-center gap-2 flex-1 min-w-0">
            <span
              v-if="item.command"
              class="command-seal inline-flex items-center py-badge-y px-badge-x text-caption font-semibold rounded-1 text-accent-strong whitespace-nowrap shrink-0"
            >
              {{ getCommandLabel(item.command) }}
            </span>
            <span class="text-sm text-ink-0 truncate">{{ item.query }}</span>
          </div>

          <div class="flex items-center shrink-0">
            <AppButton
              variant="text"
              shape="square"
              size="xs"
              icon="close"
              tabindex="-1"
              class="delete-btn"
              :aria-label="`删除 ${item.query} (Delete)`"
              :title="`删除 ${item.query} (Delete)`"
              @mousedown.prevent
              @click.stop="emit('remove', item.id)"
            />
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.menu-list {
  scrollbar-gutter: stable;
}

.command-seal {
  background: --mix(var(--accent), 12%);
  border: 1px solid --mix(var(--accent), 25%);
}

@media (hover: hover) {
  .clear-all-btn:hover:not(:disabled):not(:active),
  .delete-btn:hover:not(:disabled):not(:active) {
    color: var(--danger);
    background-color: var(--danger-soft);
  }
}

.clear-all-btn:active:not(:disabled),
.delete-btn:active:not(:disabled) {
  color: var(--danger);
  background-color: --mix(var(--danger), 24%);
}
</style>
