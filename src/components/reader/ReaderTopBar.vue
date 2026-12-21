<script setup lang="ts">
/**
 * 阅读器顶栏 —— 返回按钮 + 书名 + 设置/全屏工具。
 * 纯展示组件：所有动作通过 emit 交给 ReaderView 处理，自身不感知路由。
 * 按钮统一接入 AppButton（theme="reader"，暗室高对比度 Token 驱动）。
 */
import AppButton from '@/components/AppButton.vue'

defineProps<{
  title: string
  displayId: string
  /** 当前章节文案（如「第 2 話 · 标题」）；单章节作品为空字符串。 */
  chapter?: string
  hidden: boolean
  /** 桌面悬浮阅览窗是否受当前浏览器支持 */
  pipSupported?: boolean
  /** 桌面悬浮阅览窗是否处于打开状态 */
  pipOpen?: boolean
  /** 是否显示逐帧播放入口（需当前作用域至少 2 页且未打开悬浮窗） */
  canFramePlay?: boolean
}>()

defineEmits<{
  back: []
  openSettings: []
  toggleFullscreen: []
  togglePip: []
  openFramePlayer: []
}>()
</script>

<template>
  <div class="reader-chrome reader-glass reader-hideable" :data-hidden="hidden" :inert="hidden">
    <div class="reader-topbar">
      <AppButton theme="reader" variant="ghost" size="sm" icon="arrow-left" @click="$emit('back')">
        <span>返回</span>
      </AppButton>
      <div class="reader-title" :title="`${title} (${displayId}${chapter ? ' · ' + chapter : ''})`">
        <strong class="text-fit-shrink" :title="title">{{ title }}</strong>
        <span class="text-fit-shrink">{{ displayId }}</span>
        <span v-if="chapter" class="reader-chapter text-fit-shrink" :title="chapter">{{
          chapter
        }}</span>
      </div>
      <div class="reader-tools">
        <AppButton
          v-if="canFramePlay"
          theme="reader"
          variant="ghost"
          size="sm"
          icon="play"
          class="reader-tool-frame-play"
          aria-label="逐帧播放"
          title="逐帧播放（适合游戏拆帧与连续差分画集）"
          @click="$emit('openFramePlayer')"
        >
          <span class="reader-tool-label">逐帧</span>
        </AppButton>
        <AppButton
          v-if="pipSupported"
          theme="reader"
          variant="ghost"
          size="sm"
          icon="picture-in-picture"
          :title="pipOpen ? '还原到主阅读器窗口' : '在桌面悬浮阅览窗中打开'"
          @click="$emit('togglePip')"
        >
          {{ pipOpen ? '还原' : '浮窗' }}
        </AppButton>
        <AppButton theme="reader" variant="ghost" size="sm" @click="$emit('openSettings')">
          设置
        </AppButton>
        <AppButton theme="reader" variant="ghost" size="sm" @click="$emit('toggleFullscreen')">
          全屏
        </AppButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.reader-chrome {
  --_glass-bg: --mix(var(--reader-bg), 78%);
  --_glass-blur: 12px;
  position: absolute;
  inset: 0 0 auto;
  z-index: 5;
  border: 0;
  border-bottom: 1px solid var(--reader-line-soft);
}

.reader-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: if(
    media(width <= 680px): var(--space-1) var(--space-2); else: var(--space-2) var(--space-4)
  );
  min-height: calc(var(--header-h) + env(safe-area-inset-top, 0px));
  padding: calc(env(safe-area-inset-top, 0px) + var(--space-1))
    if(media(width <= 680px): var(--space-2); else: var(--page-pad)) var(--space-1);
}

.reader-title {
  flex: 1 1 5rem;
  min-width: min(5rem, 100%);
  display: grid;
}

.reader-title strong {
  font-size: var(--text-sm);
}

.reader-title span {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--reader-muted);
}

.reader-title .reader-chapter::before {
  content: ' · ';
}

.reader-tools {
  display: flex;
  flex-wrap: wrap;
  max-width: 100%;
  margin-left: auto;
  gap: if(media(width <= 680px): var(--space-1); else: var(--space-2));
}

.text-fit-shrink {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-fit: if(supports(text-fit: shrink): shrink consistent; else: none);
}

@media (width <= 680px) {
  .reader-tool-frame-play .reader-tool-label {
    display: none;
  }
}
</style>
