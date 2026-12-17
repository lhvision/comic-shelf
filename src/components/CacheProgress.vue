<script setup lang="ts">
import { computed } from 'vue'
import AppProgressBar from '@/components/AppProgressBar.vue'
import { calculateProgressPercent } from '@/utils/progress'

/**
 * 书架卡片/章节卡片上的存档进度条：三种状态一次讲清
 *  - idle     已存档 N%
 *  - running  后台存档中 N%（附呼吸动效，不抢戏）
 *  - complete 已存档 100%
 *
 * 颜色/间距全部走 tokens.css，底层依托 AppProgressBar 获得 GPU 加速与现代 CSS 变量驱动。
 */
const props = defineProps<{
  cached: number
  total: number
  /** 是否正在后台缓存（导入/缓存全部中） */
  running?: boolean
}>()

const safeTotal = computed(() => Math.max(props.total, 0))
const percent = computed(() => calculateProgressPercent(props.cached, safeTotal.value))

const complete = computed(() => safeTotal.value > 0 && props.cached >= safeTotal.value)

const label = computed(() => {
  if (props.running) return `存档中 ${percent.value}%`
  return `已存档 ${percent.value}%`
})
</script>

<template>
  <div
    class="cache-progress"
    :class="{
      'is-running': running,
      'is-complete': complete,
    }"
  >
    <div
      class="cache-progress__label"
      role="status"
      :data-running="running || undefined"
      :data-complete="complete || undefined"
    >
      <span v-if="running" class="cache-progress__dot" aria-hidden="true" />
      <span class="cache-progress__text">{{ label }}</span>
    </div>

    <AppProgressBar
      class="cache-progress__track"
      :value="props.cached"
      :max="safeTotal"
      variant="track"
      :color="complete ? 'success' : 'accent'"
      :animated="running && !complete"
      :label="label"
      :value-text="label"
    />
  </div>
</template>

<style scoped>
.cache-progress {
  display: grid;
  gap: var(--space-1);
  width: 6.5rem;
  min-width: 0;
  max-width: 100%;
}

.cache-progress__label {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-1);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
  color: var(--ink-2);
}

.cache-progress__dot {
  position: relative;
  width: 0.45rem;
  height: 0.45rem;
  border-radius: var(--radius-pill);
  background: var(--accent);
}

.cache-progress__dot::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--accent);
  pointer-events: none;
  animation: if(
    media(prefers-reduced-motion: reduce): none; else: pulse-ring var(--duration-2) var(--ease-out)
      infinite;
  );
}

.cache-progress__label[data-running] {
  color: var(--accent-strong);
}

.cache-progress__label[data-complete] {
  color: var(--success);
}

.cache-progress__label[data-complete] .cache-progress__dot {
  display: none;
}
</style>
