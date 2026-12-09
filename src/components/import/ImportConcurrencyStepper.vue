<script setup lang="ts">
/**
 * @file ImportConcurrencyStepper.vue
 * @description 漫画画页下载并发控制步进器组件。
 *
 * 核心功能：
 * - 并发路数展示（1~12 路/次）；
 * - 增加/减少步进按钮（支持 View Transition 扩散原点传递）；
 * - 环境变量 `COMIC_SHELF_MAX_CONCURRENT_DOWNLOADS` 锁定时呈现只读锁定提示与说明。
 */

import { useTemplateRef } from 'vue'
import AppButton from '@/components/AppButton.vue'
import AppTooltip from '@/components/AppTooltip.vue'
import AppIcon from '@/components/AppIcon.vue'

const props = defineProps<{
  /** 当前并发路数数值 */
  concurrency: number
  /** 允许调节的最小并发数 */
  min: number
  /** 允许调节的最大并发数 */
  max: number
  /** 是否处于设置保存异步加载中 */
  loading: boolean
  /** 是否已被服务器环境变量硬性锁定（锁定后禁止界面修改） */
  envControlled: boolean
}>()

const emit = defineEmits<{
  /** 触发减少并发 */
  dec: [el: HTMLElement | null]
  /** 触发增加并发 */
  inc: [el: HTMLElement | null]
}>()

const stepperRef = useTemplateRef<HTMLElement>('stepperRef')

/** 派发减少并发事件并传递当前步进器 DOM 节点 */
function handleDec() {
  emit('dec', stepperRef.value)
}

/** 派发增加并发事件并传递当前步进器 DOM 节点 */
function handleInc() {
  emit('inc', stepperRef.value)
}
</script>

<template>
  <div class="flex flex-col">
    <div class="download-settings__row">
      <span class="download-settings__title text-xs leading-none text-ink-1">下载并发</span>
      <AppTooltip
        id="concurrency-tip"
        tip="同时拉取的页数：调大存档更快，太高容易被 CDN 限流拖慢服务。"
        side="top"
        toggletip
      >
        <template #default="{ triggerAttrs }">
          <AppButton
            v-bind="triggerAttrs"
            variant="ghost"
            size="sm"
            icon="info"
            class="tooltip-icon"
            aria-label="关于下载并发"
          />
        </template>
      </AppTooltip>

      <div
        v-if="!envControlled"
        ref="stepperRef"
        class="stepper inline-flex items-center border border-line rounded-1 bg-paper-0 overflow-hidden h-7"
        role="group"
        aria-label="同时下载页数"
      >
        <button
          class="stepper__btn inline-flex items-center justify-center w-[1.6rem] h-full border-0 bg-transparent text-ink-1 text-sm cursor-pointer select-none transition-colors"
          type="button"
          :disabled="concurrency <= min || loading"
          aria-label="减少下载并发"
          @click="handleDec"
        >
          <AppIcon name="minus" size="xs" />
        </button>
        <span class="min-w-[1.8rem] px-1 text-center font-mono text-xs font-semibold text-ink-0">
          {{ concurrency }}
        </span>
        <button
          class="stepper__btn inline-flex items-center justify-center w-[1.6rem] h-full border-0 bg-transparent text-ink-1 text-sm cursor-pointer select-none transition-colors"
          type="button"
          :disabled="concurrency >= max || loading"
          aria-label="增加下载并发"
          @click="handleInc"
        >
          <AppIcon name="plus" size="xs" />
        </button>
      </div>

      <span
        v-else
        class="inline-block min-w-[1.8rem] py-badge-y px-badge-x text-center font-mono text-xs font-semibold text-ink-0 bg-paper-1 border border-line rounded-1"
      >
        {{ concurrency }}
      </span>
      <span class="download-settings__unit text-caption leading-none text-ink-2">路 / 次</span>
    </div>
    <p v-if="envControlled" class="mt-1 text-caption text-ink-2">
      已由环境变量
      <code class="font-mono text-caption text-ink-1 bg-paper-1 py-px px-1 rounded-1">
        COMIC_SHELF_MAX_CONCURRENT_DOWNLOADS
      </code>
      锁定，界面不可改。
    </p>
  </div>
</template>

<style scoped>
.download-settings__title,
.download-settings__unit {
  text-box: trim-both cap alphabetic;
}

.stepper__btn:hover:not(:disabled) {
  background-color: var(--paper-1);
  color: var(--accent);
}

.stepper__btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
</style>
