<script setup lang="ts">
/**
 * @file ReaderFramePlayer.vue
 * @description 阅读器独立逐帧播放舞台覆层（ADR 0048）。
 *
 * 核心职责：
 * 1. 全屏暗室 `<canvas>` 舞台：按视口与 DPR 自适应等比绘制 `activeFrame`，零侵入主阅读器 DOM；
 * 2. 顶部极简浮栏与底部精简 Dock：主栏仅保留进度轨、4 枚播控 `<AppButton>` 与帧率胶囊，
 *    点击帧率胶囊渐进展开预设档位、自定义 `1–60 fps` 输入与单行快捷键速查；
 * 3. 隔离快捷键与模态焦点闭环：`Tab` / `Shift+Tab` 对话框内循环、`controlsFocused` 防自动隐藏吞焦点、
 *    退出后待主顶栏解除 `inert` 再精准归还焦点；
 * 4. 严格遵循 MWG `motion` 无障碍规范（播停/重播按钮切换文案且不叠加 `aria-pressed`、减弱动效可见提示）。
 */

import { computed, useTemplateRef } from 'vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import {
  FRAME_PLAYBACK_FPS_PRESETS,
  MAX_FRAME_PLAYBACK_FPS,
  MIN_FRAME_PLAYBACK_FPS,
  useFramePlayback,
  type FrameLoader,
} from '@/composables/useFramePlayback'
import { useFramePlayerStage } from '@/composables/useFramePlayerStage'
import type { PageRecord } from '@/types'

/** `ReaderFramePlayer` 组件 Props 契约 */
export interface ReaderFramePlayerProps {
  /** 漫画来源标识 */
  source: string
  /** 漫画唯一编号 */
  sourceId: string
  /** 作品标题 */
  title: string
  /** 当前章节文案（单话作品为空字符串） */
  chapter?: string
  /** 当前作用域内的全局页码列表 */
  pages: readonly number[]
  /** 唤起播帧时的起始全局页码 */
  initialPage: number
  /** 全局页码转当前作用域本地页码函数 */
  toLocalPage: (page: number) => number
  /** 按全局页码索引的画页元数据 */
  pageRecords?: Map<number, PageRecord>
  /** 重装缓存穿透版本参数 */
  pageCacheVersion?: string
  /** 是否开启系统减弱动效偏好 */
  reducedMotion?: boolean
  /** 可选自定义帧加载器（供单测注入，不传使用默认管线） */
  frameLoader?: FrameLoader
}

const props = defineProps<ReaderFramePlayerProps>()

const emit = defineEmits<{
  /** 暂停、寻帧或步进时通知主阅读器同步当前页码 */
  commitPage: [page: number]
  /** 退出播帧舞台并携带落点全局页码 */
  close: [finalPage: number]
}>()

const dialogRef = useTemplateRef<HTMLElement>('dialogRef')
const stageRef = useTemplateRef<HTMLElement>('stageRef')
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvasRef')
const customFpsInputRef = useTemplateRef<HTMLInputElement>('customFpsInputRef')

const {
  currentIndex,
  currentPage,
  totalFrames,
  fps,
  loop,
  playing,
  buffering,
  currentFrameError,
  activeFrame,
  hasUncachedRemotePages,
  play,
  pause,
  togglePlay,
  scrubToIndex,
  endScrub,
  stepFrame,
  setFps,
  stepFpsPreset,
  toggleLoop,
  retryCurrentFrame,
} = useFramePlayback({
  source: () => props.source,
  sourceId: () => props.sourceId,
  pages: () => props.pages,
  initialPage: () => props.initialPage,
  pageRecords: () => props.pageRecords,
  pageCacheVersion: () => props.pageCacheVersion,
  reducedMotion: () => Boolean(props.reducedMotion),
  onCommitPage: (page) => emit('commitPage', page),
  frameLoader: props.frameLoader,
})

function handleClose() {
  pause(false)
  emit('close', currentPage.value)
}

const {
  controlsHovered,
  chromeVisible,
  chromeTranslucent,
  fpsPanelOpen,
  customFpsText,
  reducedMotionHintVisible,
  onStagePointerMove,
  handleStageClick,
  onControlsFocusIn,
  onControlsFocusOut,
  toggleFpsPanel,
  selectFpsPreset,
  onCustomFpsFocus,
  onCustomFpsInput,
  commitCustomFps,
  onScrubInput,
  handleStepFrame,
  handleTogglePlay,
  cancelFpsEditAutoResume,
} = useFramePlayerStage({
  dialogRef,
  stageRef,
  canvasRef,
  customFpsInputRef,
  activeFrame,
  playing,
  buffering,
  currentFrameError,
  fps,
  initialReducedMotion: Boolean(props.reducedMotion),
  onPlay: play,
  onPause: pause,
  onTogglePlay: togglePlay,
  onStepFrame: stepFrame,
  onSetFps: setFps,
  onStepFpsPreset: stepFpsPreset,
  onToggleLoop: toggleLoop,
  onScrubToIndex: scrubToIndex,
  onClose: handleClose,
})

const displayFrameNumber = computed(() => {
  if (totalFrames.value === 0) return 0
  return props.toLocalPage(currentPage.value)
})

const isAtLastFrame = computed(
  () =>
    !playing.value &&
    !loop.value &&
    totalFrames.value > 1 &&
    currentIndex.value >= totalFrames.value - 1,
)

const playActionLabel = computed(() => {
  if (playing.value) return '暂停'
  if (isAtLastFrame.value) return '重播'
  return '播放'
})

const playActionIcon = computed(() => {
  if (playing.value) return 'pause'
  if (isAtLastFrame.value) return 'refresh'
  return 'play'
})

const canSkipFailedFrame = computed(
  () => totalFrames.value > 1 && (loop.value || currentIndex.value < totalFrames.value - 1),
)

const statusAnnouncement = computed(() => {
  if (currentFrameError.value) {
    return `第 ${displayFrameNumber.value} 帧加载失败，请重试或跳过此帧`
  }
  if (buffering.value && playing.value) {
    return '正在缓冲画帧'
  }
  if (isAtLastFrame.value) {
    return '已播放至末帧'
  }
  return ''
})
</script>

<template>
  <section
    ref="dialogRef"
    class="frame-player"
    role="dialog"
    aria-modal="true"
    aria-label="逐帧播放"
    tabindex="-1"
    @pointermove="onStagePointerMove"
  >
    <header
      class="frame-player-topbar reader-glass reader-hideable"
      :data-hidden="!chromeVisible"
      :data-translucent="chromeTranslucent"
      :inert="!chromeVisible"
      @mouseenter="controlsHovered = true"
      @mouseleave="controlsHovered = false"
      @focusin="onControlsFocusIn"
      @focusout="onControlsFocusOut"
    >
      <div class="frame-player-heading">
        <span class="frame-player-badge">逐帧播放</span>
        <strong class="frame-player-title" :title="title">{{ title }}</strong>
        <span v-if="chapter" class="frame-player-chapter" :title="chapter">{{ chapter }}</span>
      </div>

      <div class="frame-player-top-actions">
        <span v-if="hasUncachedRemotePages" class="frame-player-uncached-hint">
          <AppIcon name="info" size="xs" />
          <span class="uncached-hint-full">部分画页未存档，已降速缓冲；建议先在详情页存档</span>
          <span class="uncached-hint-compact">未存档 · 降速缓冲</span>
        </span>
        <AppButton
          theme="reader"
          variant="ghost"
          size="sm"
          icon="close"
          title="退出逐帧播放 (Esc)"
          @click="handleClose"
        >
          退出
        </AppButton>
      </div>
    </header>

    <div ref="stageRef" class="frame-player-stage" @click="handleStageClick">
      <canvas ref="canvasRef" class="frame-player-canvas" aria-hidden="true" />

      <div v-if="!activeFrame && !currentFrameError" class="frame-player-empty" aria-hidden="true">
        <span class="frame-player-dot" />
        <span>正在准备画帧…</span>
      </div>

      <div v-if="currentFrameError" class="frame-player-error" @click.stop>
        <p class="frame-player-error-text">
          第 {{ displayFrameNumber }} 帧加载失败，请检查网络或先在详情页存档
        </p>
        <div class="frame-player-error-actions">
          <AppButton
            theme="reader"
            variant="primary"
            size="sm"
            icon="refresh"
            @click="retryCurrentFrame"
          >
            重试当前帧
          </AppButton>
          <AppButton
            v-if="canSkipFailedFrame"
            theme="reader"
            variant="ghost"
            size="sm"
            icon="skip-forward"
            @click="handleStepFrame(1)"
          >
            跳过此帧
          </AppButton>
        </div>
      </div>

      <div v-if="buffering && activeFrame && !currentFrameError" class="frame-player-status-pill">
        <span class="frame-player-dot" aria-hidden="true" />
        <span>缓冲中…</span>
      </div>

      <div
        v-else-if="reducedMotionHintVisible && !playing && activeFrame && !currentFrameError"
        class="frame-player-status-pill"
      >
        <AppIcon name="info" size="xs" />
        <span>已按减弱动效暂停，点击播放或按 Space 开始</span>
      </div>
    </div>

    <footer
      class="frame-player-dock reader-glass reader-hideable"
      :data-hidden="!chromeVisible"
      :data-translucent="chromeTranslucent"
      :inert="!chromeVisible"
      @mouseenter="controlsHovered = true"
      @mouseleave="controlsHovered = false"
      @focusin="onControlsFocusIn"
      @focusout="onControlsFocusOut"
      @click.stop
    >
      <div
        id="frame-fps-panel"
        class="frame-fps-panel"
        :data-open="fpsPanelOpen"
        :aria-hidden="!fpsPanelOpen"
        :inert="!fpsPanelOpen"
        role="region"
        aria-label="帧率与快捷键"
      >
        <div class="frame-fps-panel-inner">
          <div class="frame-fps-panel-row">
            <span class="frame-fps-label">预设帧率</span>
            <div class="frame-fps-chips" role="group" aria-label="预设帧率档位">
              <button
                v-for="preset in FRAME_PLAYBACK_FPS_PRESETS"
                :key="preset"
                type="button"
                class="frame-fps-btn"
                :aria-pressed="fps === preset"
                @click="selectFpsPreset(preset)"
              >
                {{ preset }}
              </button>
            </div>
            <div class="frame-fps-custom-field">
              <label class="frame-fps-custom-label" for="frame-custom-fps-input">自定义</label>
              <input
                id="frame-custom-fps-input"
                ref="customFpsInputRef"
                :value="customFpsText"
                type="text"
                inputmode="decimal"
                pattern="[0-9]*(\.[0-9])?"
                class="frame-fps-input"
                :aria-label="`自定义帧率（${MIN_FRAME_PLAYBACK_FPS} 至 ${MAX_FRAME_PLAYBACK_FPS} fps）`"
                @focus="onCustomFpsFocus"
                @input="onCustomFpsInput"
                @blur="commitCustomFps(false)"
              />
              <span class="frame-fps-range">
                {{ MIN_FRAME_PLAYBACK_FPS }}–{{ MAX_FRAME_PLAYBACK_FPS }} fps
              </span>
            </div>
          </div>
          <p class="frame-shortcuts-hint">
            快捷键：Space 播停 · ←/→ 逐帧 · ↑/↓ 调速 · L 循环 · Esc 退出
          </p>
        </div>
      </div>

      <div class="frame-player-timeline">
        <input
          type="range"
          class="frame-player-scrubber"
          :min="0"
          :max="Math.max(0, totalFrames - 1)"
          :value="currentIndex"
          :disabled="totalFrames <= 1"
          aria-label="播放帧进度"
          :aria-valuetext="`第 ${displayFrameNumber} 帧，共 ${totalFrames} 帧`"
          @input="onScrubInput"
          @change="endScrub"
        />
        <span class="frame-player-counter">
          {{ displayFrameNumber }} / {{ totalFrames }}
          <span v-if="isAtLastFrame" class="frame-end-tag">末帧</span>
        </span>
      </div>

      <div class="frame-player-controls">
        <div class="frame-player-transport" role="group" aria-label="播放控制">
          <AppButton
            theme="reader"
            variant="ghost"
            size="sm"
            shape="square"
            icon="skip-back"
            :disabled="totalFrames <= 1 || (!loop && currentIndex <= 0)"
            aria-label="上一帧"
            title="上一帧 (←)"
            @click="handleStepFrame(-1)"
          />

          <AppButton
            theme="reader"
            variant="primary"
            size="sm"
            :icon="playActionIcon"
            class="frame-play-btn"
            :disabled="totalFrames <= 1"
            :aria-label="playActionLabel"
            :title="`${playActionLabel} (Space)`"
            @pointerdown="cancelFpsEditAutoResume"
            @click="handleTogglePlay"
          >
            {{ playActionLabel }}
          </AppButton>

          <AppButton
            theme="reader"
            variant="ghost"
            size="sm"
            shape="square"
            icon="skip-forward"
            :disabled="totalFrames <= 1 || (!loop && currentIndex >= totalFrames - 1)"
            aria-label="下一帧"
            title="下一帧 (→)"
            @click="handleStepFrame(1)"
          />

          <AppButton
            theme="reader"
            variant="ghost"
            size="sm"
            icon="repeat"
            class="frame-loop-btn"
            :aria-pressed="loop"
            aria-label="循环播放"
            :title="loop ? '关闭循环播放 (L)' : '开启循环播放 (L)'"
            @click="toggleLoop"
          >
            <span class="frame-loop-label">循环</span>
          </AppButton>
        </div>

        <AppButton
          theme="reader"
          variant="ghost"
          size="sm"
          class="frame-fps-trigger"
          :aria-expanded="fpsPanelOpen"
          aria-controls="frame-fps-panel"
          title="调节播放帧率（可用 ↑/↓ 快捷调速）"
          @click="toggleFpsPanel"
        >
          <span class="frame-fps-trigger-value">{{ fps }} fps</span>
          <template #suffix>
            <AppIcon :name="fpsPanelOpen ? 'chevron-down' : 'chevron-up'" size="xs" />
          </template>
        </AppButton>
      </div>
    </footer>

    <span class="visually-hidden" role="status" aria-live="polite">{{ statusAnnouncement }}</span>
  </section>
</template>

<style scoped>
.frame-player {
  position: fixed;
  inset: 0;
  z-index: var(--z-header);
  display: grid;
  grid-template-rows: 1fr;
  background: var(--reader-bg);
  color: var(--reader-ink);
  overflow: hidden;
  user-select: none;
  outline: none;
}

.frame-player-topbar {
  --_glass-bg: --mix(var(--reader-bg), 84%);
  --_glass-blur: 12px;
  position: absolute;
  inset: 0 0 auto;
  z-index: 3;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-4);
  min-height: calc(var(--header-h) + env(safe-area-inset-top, 0px));
  padding: calc(env(safe-area-inset-top, 0px) + var(--space-1-5)) var(--page-pad) var(--space-1-5);
  border: 0;
  border-bottom: 1px solid var(--reader-line-soft);
  transition:
    background-color var(--duration-2) var(--ease-out),
    border-color var(--duration-2) var(--ease-out),
    opacity var(--duration-2) var(--ease-out),
    transform var(--duration-2) var(--ease-out);
}

.frame-player-topbar[data-translucent='true'] {
  --_glass-bg: --mix(var(--reader-bg), 52%);
  --_glass-blur: 10px;
}

.frame-player-heading {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  flex: 1 1 10rem;
}

.frame-player-badge {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  padding: var(--space-badge-y) var(--space-2);
  border: 1px solid --mix(var(--reader-accent), 45%);
  border-radius: var(--radius-1);
  background: --mix(var(--reader-accent), 22%);
  color: var(--reader-ink);
  font-size: var(--text-caption);
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
}

.frame-player-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-sm);
}

.frame-player-chapter {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--reader-muted);
}

.frame-player-top-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-left: auto;
}

.frame-player-uncached-hint {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-badge-y) var(--space-2);
  border: 1px solid --mix(var(--reader-warning), 35%);
  border-radius: var(--radius-pill);
  background: --mix(var(--reader-warning), 14%);
  color: var(--reader-warning);
  font-size: var(--text-caption);
  line-height: 1.3;
}

.uncached-hint-compact {
  display: none;
}

.frame-player-stage {
  position: relative;
  width: 100%;
  height: 100dvh;
  display: grid;
  place-items: center;
  background: var(--reader-bg);
  cursor: pointer;
}

.frame-player-canvas {
  width: 100%;
  height: 100%;
  display: block;
}

.frame-player-empty,
.frame-player-error {
  position: absolute;
  z-index: 2;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  max-width: min(calc(100vw - var(--space-6) * 2), 26rem);
  padding: var(--space-4) var(--space-5);
  border: 1px solid var(--reader-line-strong);
  border-radius: var(--radius-3);
  background: var(--reader-surface-strong);
  color: var(--reader-ink);
  font-size: var(--text-sm);
  text-align: center;
}

.frame-player-empty {
  flex-direction: row;
  gap: var(--space-2);
  color: var(--reader-muted);
}

.frame-player-error-text {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--reader-ink);
  line-height: 1.5;
}

.frame-player-error-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-2);
}

.frame-player-status-pill {
  position: absolute;
  top: calc(var(--header-h) + env(safe-area-inset-top, 0px) + var(--space-3));
  left: 50%;
  translate: -50% 0;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  max-width: calc(100vw - var(--space-6) * 2);
  padding: var(--space-1) var(--space-3);
  border: 1px solid var(--reader-line-strong);
  border-radius: var(--radius-pill);
  background: var(--reader-scrim-strong);
  color: var(--reader-ink);
  font-size: var(--text-xs);
  pointer-events: none;
}

.frame-player-dot {
  width: 0.4375rem;
  height: 0.4375rem;
  border-radius: 50%;
  background: var(--reader-accent);
  flex-shrink: 0;
  animation: pulse-fade 1.2s var(--ease-out) infinite;
}

.frame-player-dock {
  --_glass-bg: --mix(var(--reader-bg), 88%);
  --_glass-border: var(--reader-line-strong);
  --_glass-blur: 12px;
  --_hide-y: var(--space-3);
  position: absolute;
  inset-inline: var(--space-4);
  bottom: max(var(--space-4), env(safe-area-inset-bottom, 0px));
  z-index: 3;
  margin-inline: auto;
  width: min(100% - var(--space-4) * 2, 42rem);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-2-5) var(--space-4);
  border-radius: var(--radius-3);
  box-shadow: 0 8px 28px var(--reader-scrim-strong);
  box-sizing: border-box;
  transition:
    background-color var(--duration-2) var(--ease-out),
    border-color var(--duration-2) var(--ease-out),
    box-shadow var(--duration-2) var(--ease-out),
    opacity var(--duration-2) var(--ease-out),
    transform var(--duration-2) var(--ease-out);
}

.frame-player-dock[data-translucent='true'] {
  --_glass-bg: --mix(var(--reader-bg), 52%);
  --_glass-border: var(--reader-line);
  --_glass-blur: 10px;
  box-shadow: 0 4px 16px var(--reader-scrim-soft);
}

.frame-fps-panel {
  interpolate-size: allow-keywords;
  height: 0;
  overflow: hidden;
  opacity: 0;
  margin-bottom: calc(var(--space-2) * -1);
  border-bottom: 1px solid transparent;
  transition:
    height var(--duration-2) var(--ease-out),
    opacity var(--duration-2) var(--ease-out),
    margin-bottom var(--duration-2) var(--ease-out),
    border-color var(--duration-2) var(--ease-out);
}

.frame-fps-panel[data-open='true'] {
  height: auto;
  opacity: 1;
  margin-bottom: 0;
  border-bottom-color: var(--reader-line-soft);
}

.frame-fps-panel-inner {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-bottom: var(--space-2-5);
}

/* Safari 27.3 尚未支持 interpolate-size：回退至 Grid 轨道 0fr ⇄ 1fr 平滑展开 */
@supports not (interpolate-size: allow-keywords) {
  .frame-fps-panel {
    display: grid;
    grid-template-rows: 0fr;
    height: auto;
    transition:
      grid-template-rows var(--duration-2) var(--ease-out),
      opacity var(--duration-2) var(--ease-out),
      margin-bottom var(--duration-2) var(--ease-out),
      border-color var(--duration-2) var(--ease-out);
  }

  .frame-fps-panel[data-open='true'] {
    grid-template-rows: 1fr;
  }

  .frame-fps-panel-inner {
    min-height: 0;
    overflow: hidden;
  }
}

.frame-fps-panel-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-3);
}

.frame-fps-label,
.frame-fps-custom-label {
  font-size: var(--text-xs);
  color: var(--reader-muted);
  white-space: nowrap;
}

.frame-fps-chips {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
}

.frame-fps-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: var(--control-xs);
  min-height: var(--control-xs);
  padding: 0 var(--space-2);
  border: 1px solid var(--reader-line);
  border-radius: var(--radius-1);
  background: var(--reader-surface);
  color: var(--reader-ink);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition:
    background-color var(--duration-1) var(--ease-out),
    border-color var(--duration-1) var(--ease-out);
}

.frame-fps-btn:focus-visible,
.frame-player-scrubber:focus-visible {
  outline: 2px solid var(--reader-accent);
  outline-offset: 2px;
}

@media (hover: hover) {
  .frame-fps-btn:not([aria-pressed='true']):hover {
    background: var(--reader-surface-hover);
    border-color: var(--reader-line-strong);
  }
}

.frame-fps-btn[aria-pressed='true'] {
  border-color: var(--reader-accent);
  background: --mix(var(--reader-accent), 26%);
  color: var(--reader-ink);
  font-weight: 600;
}

.frame-fps-custom-field {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  margin-left: auto;
}

.frame-fps-input {
  width: 3.25rem;
  min-height: var(--control-xs);
  padding: 0 var(--space-1-5);
  border: 1px solid var(--reader-line-strong);
  border-radius: var(--radius-1);
  background: var(--reader-bg);
  color: var(--reader-ink);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  text-align: center;
  outline: none;
}

.frame-fps-input:focus {
  border-color: var(--reader-accent);
}

.frame-fps-range {
  font-family: var(--font-mono);
  font-size: var(--text-caption);
  color: var(--reader-muted);
  white-space: nowrap;
}

.frame-shortcuts-hint {
  margin: 0;
  font-family: var(--font-mono);
  font-size: var(--text-caption);
  color: var(--reader-muted);
  line-height: 1.4;
}

.frame-player-timeline {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.frame-player-scrubber {
  flex: 1 1 auto;
  min-width: 0;
  height: var(--control-xs);
  margin: 0;
  accent-color: var(--reader-accent);
  cursor: pointer;
}

.frame-player-counter {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  color: var(--reader-ink);
}

.frame-end-tag {
  padding: var(--space-badge-y) var(--space-1-5);
  border: 1px solid var(--reader-line-strong);
  border-radius: var(--radius-1);
  background: var(--reader-surface-strong);
  color: var(--reader-muted);
  font-family: var(--font-body);
  font-size: var(--text-caption);
  line-height: 1.1;
}

.frame-player-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.frame-player-transport {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
}

.frame-loop-btn[aria-pressed='true'] {
  border-color: var(--reader-accent);
  background: --mix(var(--reader-accent), 24%);
  color: var(--reader-ink);
  font-weight: 600;
}

.frame-fps-trigger-value {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

@media (prefers-reduced-motion: reduce) {
  .frame-player-dot {
    animation: none;
  }
}

@media (width <= 680px) {
  .frame-player-topbar {
    padding-inline: var(--space-2);
  }

  .uncached-hint-full {
    display: none;
  }

  .uncached-hint-compact {
    display: inline;
  }

  .frame-player-dock {
    inset-inline: var(--space-2);
    width: calc(100% - var(--space-2) * 2);
    padding: var(--space-2) var(--space-3);
  }

  .frame-fps-custom-field {
    margin-left: 0;
  }

  .frame-loop-label {
    display: none;
  }

  .frame-shortcuts-hint {
    display: none;
  }
}

@media (pointer: coarse) {
  .frame-player-scrubber {
    height: var(--control-md);
  }

  .frame-fps-btn {
    min-width: var(--control-md);
    min-height: var(--control-md);
  }

  .frame-fps-input {
    min-height: var(--control-md);
    font-size: max(1rem, var(--text-sm));
  }
}
</style>
