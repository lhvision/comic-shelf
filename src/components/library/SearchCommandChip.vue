<script setup lang="ts">
/**
 * @file SearchCommandChip.vue
 * @description 搜索框命令胶囊微件（朱砂印章典藏质感）。
 *
 * 核心特性：
 * 1. 明确标识当前输入框处于专注命令状态（如台词、车号、作者）；
 * 2. 具备零 DOM 抖动、零外溢排版，内联嵌入于搜索输入框左侧；
 * 3. 支持无障碍键盘焦点与点击一键退出命令模式。
 */

import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import type { SearchCommandType } from '@/composables/useSearchCommands'

const props = defineProps<{
  command: SearchCommandType
  label: string
}>()

const emit = defineEmits<{
  clear: []
}>()

const commandIcons: Record<SearchCommandType, string> = {
  dialogue: 'message-square',
  id: 'book-open',
  author: 'users',
  tag: 'tag',
  random: 'refresh',
}
</script>

<template>
  <div class="search-command-chip" :class="`is-${props.command}`">
    <div class="chip-badge">
      <AppIcon
        :name="commandIcons[props.command] || 'message-square'"
        size="xs"
        class="chip-icon"
      />
      <span class="chip-label">{{ props.label }}</span>
    </div>
    <AppButton
      shape="circle"
      variant="text"
      size="xs"
      icon="close"
      class="chip-clear-btn"
      :aria-label="`退出 ${props.label} 模式`"
      :title="`退出 ${props.label} 模式 (Backspace)`"
      @click.stop="emit('clear')"
    />
  </div>
</template>

<style scoped>
.search-command-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  background: --mix(var(--accent), 10%, var(--paper-1));
  border: 1px solid --mix(var(--accent), 32%, var(--line));
  border-radius: var(--radius-pill);
  padding: 0 var(--space-1) 0 var(--space-2);
  height: 2.4rem;
  flex-shrink: 0;
  user-select: none;
  animation: if(
    media(prefers-reduced-motion: reduce): none; else: chip-enter var(--duration-1) var(--ease-out)
  );
}

.chip-badge {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  color: var(--accent);
}

.chip-icon {
  width: 1.2rem;
  height: 1.2rem;
  stroke-width: 2.2;
}

.chip-label {
  font-size: var(--text-xs);
  font-weight: 600;
  letter-spacing: 0.04em;
  white-space: nowrap;
}

.chip-clear-btn {
  --btn-size: 1.6rem;
  color: var(--ink-2);
}

@media (hover: hover) {
  .chip-clear-btn:hover:not(:disabled):not(:active) {
    color: var(--accent);
    background: --mix(var(--accent), 16%);
  }
}

.chip-clear-btn:active:not(:disabled) {
  color: var(--accent-strong);
  background: --mix(var(--accent), 24%);
}

@keyframes chip-enter {
  from {
    opacity: 0;
    transform: scale(0.92);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}
</style>
