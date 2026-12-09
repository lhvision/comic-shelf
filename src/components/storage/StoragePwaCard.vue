<script setup lang="ts">
/**
 * @file StoragePwaCard.vue
 * @description PWA Prompt 模式新版本卷本装订就绪提示卡片。
 */

import AppButton from '@/components/AppButton.vue'

defineProps<{
  /** 是否检测到新版本 Service Worker 等待激活 */
  needRefresh: boolean
  /** 是否正在执行更新重载中 */
  isUpdating: boolean
}>()

const emit = defineEmits<{
  /** 触发更新并重新装订 */
  update: []
}>()
</script>

<template>
  <section
    v-if="needRefresh"
    class="storage-update-card flex-between gap-2 py-2 px-2.5 border rounded-2"
    aria-label="应用更新"
  >
    <div class="flex items-center gap-2 min-w-0">
      <span
        class="inline-grid place-items-center py-badge-y px-badge-x rounded-1 bg-accent text-accent-contrast text-caption font-semibold leading-none flex-none font-mono"
      >
        UPD
      </span>
      <div class="flex flex-col min-w-0">
        <strong class="update-card-title text-xs font-semibold text-ink-0 leading-tight">
          新卷本装订就绪
        </strong>
        <small class="text-caption text-ink-2 leading-[1.2]">应用最新功能与静态补丁</small>
      </div>
    </div>
    <AppButton
      variant="primary"
      size="xs"
      icon="refresh"
      class="flex-none"
      :loading="isUpdating"
      @click="emit('update')"
    >
      {{ isUpdating ? '装订中…' : '立即装订' }}
    </AppButton>
  </section>
</template>

<style scoped>
/* 双色 --mix 边框与底色留在 scoped */
.storage-update-card {
  border-color: --mix(var(--accent), 45%, var(--line));
  background: --mix(var(--accent-soft), 40%, var(--paper-0));
}
</style>
