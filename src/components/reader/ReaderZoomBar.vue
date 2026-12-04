<script setup lang="ts">
/**
 * @file ReaderZoomBar.vue
 * @description 阅读器画页放大态底部悬浮控制条（ADR 0042 Phase 1 / Phase 3 修订）。
 *
 * 核心职责：
 * 1. 提供「还原视图」主操作按钮，退出画页放大并还原至原始比例；
 * 2. 提供与阅读设置面板双向联动的统一渐进式「画页清晰度增强」分段控制
 *    （基础三档「关 / 柔和 / 清晰」，仅在设备支持 WebGPU + `shader-f16` 时追加第四档「高清修复」）；
 * 3. 在开启「高清修复」且处于模型载入/本机离线重建瞬间提供非侵入式状态胶囊与常驻无障碍播报区（WCAG 4.1.3）；
 * 4. 当当前放大画页自然宽度 <= 900px 时展示克制、非侵入式低清原图轻提示，绝不弹窗或打断阅读；
 * 5. 严格遵循纸间暗室 Token 契约、单层 `.reader-glass` 质感与移动端 ≥44px 触控热区。
 */

import { computed } from 'vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import {
  AI_CLARITY_OPTION,
  CLARITY_OPTIONS,
  isLowResPageWidth,
  LOW_RES_WIDTH_THRESHOLD,
  useZoomClarity,
  type AiUpscaleStatus,
  type ClarityLevel,
  type ClarityOption,
} from '@/composables/useZoomClarity'

const STATIC_CLARITY_TOOLTIPS: Readonly<Record<Exclude<ClarityLevel, 'ai'>, string>> = {
  off: '关闭画页清晰度增强（显示原图）',
  soft: '柔和增强（保护细网点与自然笔触）',
  sharp: '清晰增强（强化密排小字与锐利线条）',
}

/**
 * `ReaderZoomBar` 组件 Props 契约
 */
export interface ReaderZoomBarProps {
  /** 是否显示放大态控制条（默认 true，便于独立挂载；在 ReaderView 中绑定 isZoomed） */
  visible?: boolean
  /** 当前作品的画页清晰度增强档位（统一四档：off / soft / sharp / ai） */
  clarityLevel: ClarityLevel
  /** 当前放大画页是否为低清原图（显式传入时优先；未传时按 pageWidth <= 900 自动判定） */
  isLowResPage?: boolean
  /** 当前放大画页的自然像素宽度（来自 PageRecord.w，未知时为 null/undefined） */
  pageWidth?: number | null
  /** 当前浏览器是否支持 WebGPU + shader-f16（显式传入时优先；缺省读取全局状态） */
  aiUpscaleSupported?: boolean
  /** 端侧高清修复实时运行态（显式传入时优先；缺省读取全局状态） */
  aiUpscaleStatus?: AiUpscaleStatus
}

const props = withDefaults(defineProps<ReaderZoomBarProps>(), {
  visible: true,
  isLowResPage: undefined,
  pageWidth: null,
  aiUpscaleSupported: undefined,
  aiUpscaleStatus: undefined,
})

const emit = defineEmits<{
  /** 点击「还原视图」退出画页放大 */
  reset: []
  /** 切换当前作品的画页清晰度增强档位 */
  'update:clarityLevel': [level: ClarityLevel]
}>()

const { aiUpscaleSupported: storeAiUpscaleSupported, aiUpscaleStatus: storeAiUpscaleStatus } =
  useZoomClarity()

const effectiveAiUpscaleSupported = computed<boolean>(
  () => props.aiUpscaleSupported ?? storeAiUpscaleSupported.value,
)

const effectiveAiUpscaleStatus = computed<AiUpscaleStatus>(
  () => props.aiUpscaleStatus ?? storeAiUpscaleStatus.value,
)

const clarityOptions = computed<ReadonlyArray<ClarityOption>>(() =>
  effectiveAiUpscaleSupported.value ? [...CLARITY_OPTIONS, AI_CLARITY_OPTION] : CLARITY_OPTIONS,
)

const effectiveClarityLevel = computed<ClarityLevel>(() =>
  props.clarityLevel === 'ai' && !effectiveAiUpscaleSupported.value ? 'soft' : props.clarityLevel,
)

const isAiModeSelected = computed<boolean>(
  () => effectiveAiUpscaleSupported.value && effectiveClarityLevel.value === 'ai',
)

const aiStatusLabel = computed<string>(() => {
  if (!isAiModeSelected.value) return ''
  if (effectiveAiUpscaleStatus.value === 'downloading') return '载入模型'
  if (effectiveAiUpscaleStatus.value === 'processing') return '修复中'
  return ''
})

const aiStatusAnnouncement = computed<string>(() => {
  if (!isAiModeSelected.value) return ''
  if (effectiveAiUpscaleStatus.value === 'downloading') return '画页高清修复：正在载入模型'
  if (effectiveAiUpscaleStatus.value === 'processing') return '画页高清修复：修复中'
  return ''
})

function getClarityTooltip(level: ClarityLevel): string {
  if (level !== 'ai') {
    return STATIC_CLARITY_TOOLTIPS[level]
  }
  if (!isAiModeSelected.value) {
    return '画页高清修复（本机离线 2× 细节重建，常规页整页重建、平移即刻复现，不联网、不改动书库数据）'
  }
  if (effectiveAiUpscaleStatus.value === 'downloading') {
    return '画页高清修复：正在本机离线载入修复模型（不联网、不改动书库数据）'
  }
  if (effectiveAiUpscaleStatus.value === 'processing') {
    return '画页高清修复：正在本机离线重建 2× 画页细节（不联网、不改动书库数据）'
  }
  if (effectiveAiUpscaleStatus.value === 'fallback') {
    return '画页高清修复：当前已静默回退至柔和增强，不联网、不改动书库数据'
  }
  return '已开启画页高清修复（本机离线 2× 细节重建，常规页整页重建、平移即刻复现，不联网、不改动书库数据）'
}

const validPageWidth = computed<number | null>(() => {
  if (typeof props.pageWidth !== 'number' || !Number.isFinite(props.pageWidth)) {
    return null
  }
  const rounded = Math.round(props.pageWidth)
  return rounded > 0 ? rounded : null
})

const showLowResBadge = computed<boolean>(() => {
  if (typeof props.isLowResPage === 'boolean') {
    return props.isLowResPage
  }
  return isLowResPageWidth(validPageWidth.value)
})

const formattedWidth = computed<string>(() =>
  validPageWidth.value !== null ? `${validPageWidth.value}px` : '',
)

const lowResTitle = computed<string>(() => {
  const prefix =
    validPageWidth.value !== null
      ? `当前画页原图宽 ${validPageWidth.value}px（≤ ${LOW_RES_WIDTH_THRESHOLD}px）`
      : '当前画页为低清原图'
  if (isAiModeSelected.value) {
    if (effectiveAiUpscaleStatus.value === 'fallback') {
      return `${prefix}，当前已静默回退至画页清晰度增强`
    }
    return `${prefix}，已启用画页高清修复`
  }
  return effectiveClarityLevel.value !== 'off'
    ? `${prefix}，已启用画页清晰度增强`
    : `${prefix}，可开启画页清晰度增强改善放大细节`
})

function selectClarity(level: ClarityLevel) {
  if (level === effectiveClarityLevel.value) return
  emit('update:clarityLevel', level)
}
</script>

<template>
  <Transition name="zoom-pill">
    <div
      v-if="visible"
      class="reader-zoom-bar reader-glass"
      role="toolbar"
      aria-label="画页放大控制"
    >
      <div class="zoom-bar-primary">
        <AppButton
          theme="reader"
          variant="primary"
          size="sm"
          icon="refresh"
          class="reader-zoom-reset-btn"
          title="还原画页原始比例 (Esc 或双击任意处)"
          @click="emit('reset')"
        >
          <span>还原视图</span>
        </AppButton>

        <span class="zoom-bar-divider" aria-hidden="true" />

        <div class="zoom-clarity-cluster">
          <span class="zoom-clarity-label" aria-hidden="true">
            <AppIcon name="eye" size="xs" />
            <span class="zoom-clarity-label-text">清晰度</span>
          </span>

          <div class="zoom-clarity-group" role="group" aria-label="画页清晰度增强">
            <button
              v-for="option in clarityOptions"
              :key="option.value"
              type="button"
              class="zoom-clarity-btn touch-target--y"
              :data-level="option.value"
              :aria-label="option.value === 'ai' ? '画页高清修复' : undefined"
              :aria-pressed="effectiveClarityLevel === option.value"
              :title="getClarityTooltip(option.value)"
              @click="selectClarity(option.value)"
            >
              <AppIcon v-if="option.value === 'ai'" name="upscale" size="xs" />
              <span>{{ option.label }}</span>
            </button>
          </div>
        </div>
      </div>

      <span
        v-if="aiStatusLabel"
        class="zoom-ai-status"
        aria-hidden="true"
        :data-status="effectiveAiUpscaleStatus"
      >
        <span class="zoom-ai-status-dot" />
        <span>{{ aiStatusLabel }}</span>
      </span>

      <span
        v-if="effectiveAiUpscaleSupported"
        class="visually-hidden zoom-ai-live"
        role="status"
        aria-live="polite"
        >{{ aiStatusAnnouncement }}</span
      >

      <span v-if="showLowResBadge" class="zoom-low-res-badge" role="status" :title="lowResTitle">
        <AppIcon name="info" size="xs" />
        <span class="zoom-low-res-text">低清原图</span>
        <span v-if="formattedWidth" class="zoom-low-res-width">{{ formattedWidth }}</span>
      </span>
    </div>
  </Transition>
</template>

<style scoped>
.reader-zoom-bar {
  --_glass-bg: --mix(var(--reader-bg), 90%);
  --_glass-border: var(--reader-line-strong);
  --_glass-blur: 10px;
  position: absolute;
  inset-inline: 0;
  bottom: max(var(--space-6), env(safe-area-inset-bottom, 0px));
  margin-inline: auto;
  width: fit-content;
  z-index: calc(var(--z-nav) + 5);
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  max-width: calc(100% - var(--space-4) * 2);
  padding: var(--space-1-5) var(--space-2);
  border-radius: var(--radius-3);
  color: var(--reader-ink);
  box-shadow: var(--shadow-3);
  pointer-events: auto;
  box-sizing: border-box;
}

.zoom-bar-primary {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-width: 0;
}

.zoom-bar-divider {
  width: 1px;
  height: 1.25rem;
  background: var(--reader-line);
  flex-shrink: 0;
}

.zoom-clarity-cluster {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  min-width: 0;
  max-width: 100%;
}

.zoom-clarity-label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  color: --mix(var(--reader-ink), 78%);
  font-size: var(--text-xs);
  white-space: nowrap;
  flex-shrink: 0;
}

.zoom-clarity-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--space-0-5);
  max-width: 100%;
  padding: var(--space-0-5);
  border: 1px solid var(--reader-line);
  border-radius: var(--radius-2);
  background: var(--reader-surface);
}

.zoom-clarity-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-height: 1.75rem;
  padding: var(--space-0-5) var(--space-2-5);
  border: 1px solid transparent;
  border-radius: var(--radius-1);
  background: transparent;
  color: --mix(var(--reader-ink), 78%);
  font-family: var(--font-body);
  font-size: var(--text-xs);
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
  transition:
    color var(--duration-1) var(--ease-out),
    background-color var(--duration-1) var(--ease-out),
    border-color var(--duration-1) var(--ease-out);
}

.zoom-clarity-btn:focus-visible {
  outline: 2px solid var(--reader-accent);
  outline-offset: 2px;
}

@media (hover: hover) {
  .zoom-clarity-btn:not([aria-pressed='true']):hover {
    color: var(--reader-ink);
    background: var(--reader-surface-strong);
  }
}

.zoom-clarity-btn[aria-pressed='true'] {
  color: var(--reader-ink);
  font-weight: 600;
}

.zoom-clarity-btn[data-level='off'][aria-pressed='true'] {
  background: var(--reader-surface-hover);
  border-color: var(--reader-line-strong);
}

.zoom-clarity-btn:not([data-level='off'])[aria-pressed='true'] {
  background: --mix(var(--reader-accent), 24%);
  border-color: var(--reader-accent);
}

.zoom-ai-status {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-badge-y) var(--space-2);
  border: 1px solid --mix(var(--reader-accent), 35%);
  border-radius: var(--radius-pill);
  background: --mix(var(--reader-accent), 14%);
  color: --mix(var(--reader-ink), 86%);
  font-family: var(--font-body);
  font-size: var(--text-caption);
  font-size-adjust: ch-width 0.48;
  line-height: 1.3;
  white-space: nowrap;
  user-select: none;
}

.zoom-ai-status-dot {
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 50%;
  background: var(--reader-accent);
  flex-shrink: 0;
  animation: pulse-fade 1.4s var(--ease-out) infinite;
}

.zoom-low-res-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-badge-y) var(--space-2);
  border: 1px solid --mix(var(--reader-warning), 30%);
  border-radius: var(--radius-pill);
  background: --mix(var(--reader-warning), 14%);
  color: var(--reader-warning);
  font-size: var(--text-caption);
  line-height: 1.3;
  white-space: nowrap;
  user-select: none;
}

.zoom-low-res-width {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.zoom-pill-enter-active,
.zoom-pill-leave-active {
  transition:
    opacity var(--duration-2) var(--ease-out),
    translate var(--duration-2) var(--ease-out);
}

.zoom-pill-enter-from,
.zoom-pill-leave-to {
  opacity: 0;
  translate: 0 var(--space-2);
}

@media (prefers-reduced-motion: reduce) {
  .zoom-pill-enter-active,
  .zoom-pill-leave-active {
    transition: opacity var(--duration-1) var(--ease-out);
  }

  .zoom-pill-enter-from,
  .zoom-pill-leave-to {
    translate: 0 0;
  }

  .zoom-ai-status-dot {
    animation: none;
  }
}

@media (max-width: 680px), (max-width: 42.5em) {
  .reader-zoom-bar {
    gap: var(--space-1-5);
    padding: var(--space-1-5);
  }

  .zoom-bar-primary {
    gap: var(--space-1-5);
  }

  .zoom-bar-divider {
    display: none;
  }

  .zoom-clarity-label-text {
    display: none;
  }

  .zoom-clarity-btn {
    padding: var(--space-0-5) var(--space-2);
  }
}

@media (max-width: 480px) {
  .reader-zoom-bar {
    max-width: calc(100% - var(--space-2) * 2);
  }
}

@media (max-width: 360px) {
  .zoom-clarity-label {
    display: none;
  }
}

@media (pointer: coarse) {
  .zoom-clarity-btn {
    min-width: var(--control-md);
    min-height: var(--control-sm);
  }
}
</style>
