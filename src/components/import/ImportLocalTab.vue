<script setup lang="ts">
/**
 * @file ImportLocalTab.vue
 * @description 服务器本地路径扫描收录与工坊入口面板。
 *
 * 核心功能：
 * - 服务器目录路径输入与格式前缀 `PATH`；
 * - 竖排文字提交按钮（扫描中状态）；
 * - 自建图集工坊入口提示卡片。
 */

import { computed } from 'vue'
import AppButton from '@/components/AppButton.vue'

/** 绑定的本地路径输入值（v-model:localPath） */
const localPathModel = defineModel<string>('localPath', { default: '' })

const props = defineProps<{
  /** 是否正在执行本地目录扫描与收录请求 */
  localImporting: boolean
}>()

const emit = defineEmits<{
  /** 触发提交本地路径收录 */
  submit: []
  /** 跳转至自建工坊页面 */
  workshop: []
}>()

/** 竖排按钮文字 */
const localBtnText = computed(() => (props.localImporting ? '扫描中…' : '一键收录'))
</script>

<template>
  <div class="local-tab-controls">
    <form class="import-form" @submit.prevent="emit('submit')">
      <label class="field import-field">
        <span class="field-prefix">PATH</span>
        <input
          v-model="localPathModel"
          type="text"
          autocomplete="off"
          placeholder="public/tiya-frames 或 /comics/title"
          aria-label="服务器本地目录路径"
        />
      </label>
      <button
        class="import-submit-btn"
        type="submit"
        :disabled="!localPathModel.trim() || localImporting"
        aria-label="一键收录"
      >
        <span class="vertical-text">
          <span v-for="(char, idx) in localBtnText" :key="idx">{{ char }}</span>
        </span>
      </button>
    </form>

    <div class="workshop-card">
      <span class="workshop-hint">需要上传多图或编排多章节？</span>
      <AppButton
        variant="ghost"
        size="xs"
        icon="arrow-right"
        icon-position="right"
        class="workshop-btn"
        @click="emit('workshop')"
      >
        进入自建图集工坊
      </AppButton>
    </div>
  </div>
</template>

<style scoped>
.local-tab-controls {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.workshop-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  background: var(--paper-0);
  border: 1px dashed var(--line);
  border-radius: var(--radius-2);
}

.workshop-hint {
  font-size: var(--text-xs);
  color: var(--ink-2);
}

.workshop-btn {
  color: var(--accent);
  font-weight: 600;
}

.workshop-btn:hover {
  color: var(--accent-strong);
}
</style>
