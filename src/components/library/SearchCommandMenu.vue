<script setup lang="ts">
/**
 * @file SearchCommandMenu.vue
 * @description 搜索框快捷指令选单浮层。
 *
 * 核心特性：
 * 1. 当用户在搜索框键入 '/' 时展开，展示可用快捷指令集；
 * 2. 纯声明式纸面清单排版，呈现指令名称、别名与功能说明；
 * 3. 严格遵循 WAI-ARIA Listbox 无障碍标准，支持键盘焦点导航与回车/Tab 补全；
 * 4. 纸间水墨质感与朱砂提示徽印。
 */

import { nextTick, useTemplateRef, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import type { SearchCommandDef } from '@/composables/useSearchCommands'

const focusedIndex = defineModel<number>('focusedIndex', { default: 0 })

const props = defineProps<{
  open: boolean
  commands: SearchCommandDef[]
}>()

const emit = defineEmits<{
  select: [cmd: SearchCommandDef]
}>()

const menuListRef = useTemplateRef<HTMLElement>('menuListRef')

watch(focusedIndex, async (idx) => {
  if (idx === undefined || idx < 0) return
  await nextTick()
  // ref 必须在 nextTick 之后再取：选中指令时 open 会同时置 false，
  // v-if 整块卸载会把 ref 抹成 null，在 await 之前判空挡不住
  const list = menuListRef.value
  if (!list) return
  const activeEl = list.querySelector<HTMLElement>(`#cmd-opt-${idx}`)
  if (activeEl && typeof activeEl.scrollIntoView === 'function') {
    activeEl.scrollIntoView({ block: 'nearest' })
  }
})

function onMouseEnter(idx: number) {
  focusedIndex.value = idx
}

function onClickItem(cmd: SearchCommandDef) {
  emit('select', cmd)
}
</script>

<template>
  <Transition name="fade-slide">
    <div
      v-if="props.open"
      class="command-menu-popover search-popover select-none"
      role="region"
      aria-label="搜索框快捷指令选单"
    >
      <div class="search-popover-head">
        <div class="flex items-center gap-1 text-ink-1">
          <AppIcon name="search" size="xs" class="text-accent" />
          <span class="header-title text-xs font-semibold tracking-[0.04em] text-ink-0">
            快捷指令选单
          </span>
        </div>
        <div class="flex items-center gap-1">
          <kbd class="kbd-hint">↑↓ 导航</kbd>
          <kbd class="kbd-hint">Tab / ↵ 补全</kbd>
        </div>
      </div>

      <div
        id="search-command-menu"
        ref="menuListRef"
        class="p-1 max-h-96 overflow-y-auto"
        role="listbox"
        aria-label="快捷指令列表"
      >
        <div
          v-for="(cmd, idx) in props.commands"
          :id="`cmd-opt-${idx}`"
          :key="cmd.id"
          class="menu-item group flex items-center gap-3 py-2 px-3 rounded-1 cursor-pointer transition-colors hover:bg-paper-2"
          :class="{ 'is-focused': focusedIndex === idx, 'bg-paper-2': focusedIndex === idx }"
          role="option"
          :aria-selected="focusedIndex === idx"
          @mouseenter="onMouseEnter(idx)"
          @click="onClickItem(cmd)"
        >
          <div class="shrink-0">
            <span
              class="command-tag inline-block py-badge-y px-badge-x rounded-1 text-accent font-mono text-xs font-bold"
            >
              {{ cmd.name }}
            </span>
          </div>

          <div class="flex-1 min-w-0 flex flex-col gap-0.5">
            <span class="text-xs font-medium text-ink-0 leading-[1.3]">{{ cmd.description }}</span>
            <span class="text-caption text-ink-2">
              别名: {{ cmd.aliases.map((a) => `/${a}`).join(', ') }}
            </span>
          </div>

          <div class="shrink-0" aria-hidden="true">
            <span
              class="text-caption transition-opacity group-hover:opacity-100 group-hover:text-accent"
              :class="focusedIndex === idx ? 'opacity-100 text-accent' : 'opacity-0 text-ink-2'"
            >
              ↵ 确认
            </span>
          </div>
        </div>

        <div
          v-if="props.commands.length === 0"
          class="menu-empty p-4 text-center text-xs text-ink-2"
        >
          <span>未找到匹配的快捷指令</span>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.command-tag {
  background: --mix(var(--accent), 12%, var(--paper-1));
  border: 1px solid --mix(var(--accent), 30%);
}
</style>
