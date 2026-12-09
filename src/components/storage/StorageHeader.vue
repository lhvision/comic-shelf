<script setup lang="ts">
/**
 * @file StorageHeader.vue
 * @description 存储管理浮层头部组件（展示标题与 PWA 独立桌面应用安装入口）。
 */

import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'

defineProps<{
  /** 浏览器是否支持并触发了 PWA 安装提示（Chromium/Android 原生事件） */
  canInstall: boolean
  /** 当前是否已在 Standalone 独立视口运行 */
  isStandalone: boolean
  /** 当前是否处于 iOS Safari 且尚未添加至主屏（展示原生添加引导） */
  showIosGuide?: boolean
}>()

const emit = defineEmits<{
  /** 点击安装桌面应用事件 */
  install: []
}>()
</script>

<template>
  <header class="flex items-start justify-between gap-2">
    <div>
      <h3 class="panel-title m-0 font-display text-sm font-semibold text-ink-0 leading-[1.2]">
        阅览室设备与离线
      </h3>
      <span class="panel-subtitle block text-caption text-ink-2 tracking-[0.04em] mt-px font-mono">
        LOCAL STORAGE &amp; PWA
      </span>
    </div>

    <div>
      <AppButton
        v-if="canInstall"
        variant="soft"
        size="xs"
        icon="download"
        class="pwa-install-btn"
        title="将纸间添加至主屏幕或桌面独立运行"
        @click="emit('install')"
      >
        安装至桌面
      </AppButton>
      <span
        v-else-if="showIosGuide"
        class="pwa-ios-guide-pill inline-flex items-center gap-1 py-badge-y px-badge-x border border-dashed rounded-1 bg-paper-1 text-ink-1 font-mono text-caption select-none"
        title="在 iOS Safari 点击底栏分享按钮，选择「添加到主屏幕」即可作为独立应用全屏运行"
      >
        <AppIcon name="upload" size="xs" :stroke-width="1.8" />
        <span>Safari 分享</span>
        <AppIcon name="arrow-right" size="xs" />
        <span>加到主屏幕</span>
      </span>
      <span v-else-if="isStandalone" class="font-mono text-caption text-ink-2">
        〔 独立应用 〕
      </span>
    </div>
  </header>
</template>

<style scoped>
/* AppButton 专属 --mix + if(prefers-reduced-motion) 覆写与 iOS 引导虚线描边留在 scoped */
.pwa-install-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-badge-y) var(--space-badge-x);
  border: 1px solid --mix(var(--accent), 35%, var(--line));
  border-radius: var(--radius-1);
  background: var(--accent-soft);
  color: var(--accent-strong);
  font-family: var(--font-mono);
  font-size: var(--text-caption);
  cursor: pointer;
  transition: if(
    media(prefers-reduced-motion: reduce): none; else: background-color var(--duration-1)
      var(--ease-out),
    border-color var(--duration-1) var(--ease-out)
  );
}

.pwa-install-btn:hover {
  background: --mix(var(--accent), 22%, var(--paper-0));
  border-color: var(--accent);
}

.pwa-ios-guide-pill {
  border-color: --mix(var(--line), 75%, var(--accent));
}
</style>
