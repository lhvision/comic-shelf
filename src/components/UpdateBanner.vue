<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { usePwaUpdate } from '@/composables/usePwaUpdate'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'

const route = useRoute()
const { showPrompt, isUpdating, applyUpdate, dismissPrompt } = usePwaUpdate()

// 阅读器全屏沉浸模式下自动隐退，不遮挡画卷
const isReaderView = computed(() => route.name === 'reader')
const isVisible = computed(() => showPrompt.value && !isReaderView.value)
</script>

<template>
  <Transition name="update-banner">
    <aside
      v-if="isVisible"
      class="update-banner fixed left-1/2 bottom-[max(var(--space-5),env(safe-area-inset-bottom))] -translate-x-1/2 z-banner pointer-events-none w-[min(calc(100vw-2*var(--space-4)),32rem)]"
      role="alert"
      aria-live="polite"
      aria-label="纸间新卷本装订更新提示"
    >
      <div
        class="pointer-events-auto flex items-center gap-3 py-2.5 px-3.5 bg-paper-0 border border-line-strong rounded-3 shadow-2 text-ink-0"
      >
        <span
          class="grid place-items-center size-8 flex-none rounded-full border border-line bg-paper-1 text-accent-strong"
          aria-hidden="true"
        >
          <AppIcon name="archive" size="xs" :stroke-width="1.8" />
        </span>

        <div class="min-w-0 flex-1 flex flex-col gap-0.5">
          <p class="m-0 text-sm font-medium leading-tight text-ink-0">纸间已有新卷本装订就绪</p>
          <span class="font-mono text-caption tracking-[0.06em] text-ink-2">NEW ARCHIVE READY</span>
        </div>

        <div class="flex items-center gap-2 flex-none">
          <AppButton
            variant="soft"
            size="xs"
            class="apply-btn"
            :loading="isUpdating"
            @click="applyUpdate"
          >
            <template #prefix>
              <AppIcon v-if="!isUpdating" name="refresh" size="xs" :stroke-width="1.8" />
            </template>
            <span>{{ isUpdating ? '装订中…' : '立即装订' }}</span>
          </AppButton>
          <AppButton
            variant="ghost"
            size="xs"
            class="dismiss-btn"
            title="稍后装订（收起至顶栏设备卡片）"
            aria-label="稍后装订，收起提示"
            @click="dismissPrompt"
          >
            <span>稍后</span>
          </AppButton>
        </div>
      </div>
    </aside>
  </Transition>
</template>

<style scoped>
.update-banner-enter-active,
.update-banner-leave-active {
  transition:
    opacity var(--duration-2) var(--ease-out),
    translate var(--duration-2) var(--ease-out);
}

.update-banner-enter-from,
.update-banner-leave-to {
  opacity: 0;
  translate: -50% 1rem;
}
</style>
