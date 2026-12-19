<script setup lang="ts">
/**
 * 阅读器设置面板 —— 模式 / 每屏页数 / 自动切换 / 方向 / 图片适配。
 * 基于公共 Modal.vue（variant="reader" + size="lg"）构建；
 * 状态直接来自全局 `useReaderSettings`（createGlobalState 单例），
 * 面板与 ReaderView 天然共享同一份设置，修改即时响应式生效。
 */
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import {
  AUTO_TURN_INTERVALS,
  AUTO_TURN_OPTIONS,
  FIT_OPTIONS,
  MAX_AUTO_TURN_INTERVAL_SECONDS,
  MIN_AUTO_TURN_INTERVAL_SECONDS,
  MODE_OPTIONS,
  useReaderSettings,
} from '@/composables/useReaderSettings'
import { useZoomClarity, type ClarityLevel } from '@/composables/useZoomClarity'
import Modal from '@/components/Modal.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'

const DEFAULT_CUSTOM_AUTO_TURN_INTERVAL_SECONDS = 20

const props = withDefaults(
  defineProps<{
    open?: boolean
  }>(),
  {
    open: true,
  },
)

const emit = defineEmits<{ close: [] }>()

const {
  settings,
  globalSettings,
  hasActiveOverride,
  isInheritingGlobal,
  activeComicIsStrip,
  revertToGlobal,
  resetGlobalBaseline,
  pagesPerViewOptions,
} = useReaderSettings()
const { effectiveClarityLevel, availableClarityOptions, aiUpscaleStatus, setClarityLevel } =
  useZoomClarity()

const clarityDescription = computed(() => {
  if (effectiveClarityLevel.value === 'soft') {
    return '已开启柔和增强：画页放大时轻度锐化文字边缘并保护细网点，不影响本作排版继承，不改动书库数据。'
  }
  if (effectiveClarityLevel.value === 'sharp') {
    return '已开启清晰增强：画页放大时强化密排小字与线条轮廓，不影响本作排版继承，不改动书库数据。'
  }
  if (effectiveClarityLevel.value === 'ai') {
    if (aiUpscaleStatus.value === 'downloading') {
      return '画页高清修复：正在本机离线载入修复模型，就绪后于画页放大时执行本机离线 2× 细节重建（常规页整页重建、平移零延迟复现），不联网、不改动书库数据。'
    }
    if (aiUpscaleStatus.value === 'processing') {
      return '画页高清修复：正在本机离线重建当前画页 2× 细节（常规页整页重建、平移零延迟复现），异常时静默回退至柔和增强，不联网、不改动书库数据。'
    }
    if (aiUpscaleStatus.value === 'fallback') {
      return '画页高清修复：当前已静默回退至柔和增强（画页清晰度增强），不联网、不改动书库数据。'
    }
    return '已开启画页高清修复：本机离线 2× 细节重建，常规页放大后一次整页重建、平移即刻复现，超长条漫按可视区局部重建，异常时静默回退至柔和增强，不联网、不改动书库数据。'
  }
  return '仅在画页放大时补偿低清原图细节，默认关闭；仅记忆于本作，不影响排版继承全局设置，绝不改动书库数据。'
})

function selectClarity(level: ClarityLevel) {
  if (level === effectiveClarityLevel.value) return
  setClarityLevel(level)
}

const activeScopeTab = ref<'comic' | 'global'>('comic')
const currentTargetSettings = computed(() =>
  activeScopeTab.value === 'comic' ? settings : globalSettings,
)

const isCurrentSeamlessStrip = computed(
  () =>
    currentTargetSettings.value.mode === 'vertical-continuous' &&
    currentTargetSettings.value.seamless,
)

const isPagedMode = computed(() => currentTargetSettings.value.mode !== 'vertical-continuous')

const isFitDisabled = computed(() => isPagedMode.value || isCurrentSeamlessStrip.value)

const isCustomInterval = computed(
  () => !AUTO_TURN_INTERVALS.some((val) => val === currentTargetSettings.value.autoTurnInterval),
)

const customInputRef = useTemplateRef<HTMLInputElement>('customInputRef')
const customValue = ref(currentTargetSettings.value.autoTurnInterval)

watch(
  () => currentTargetSettings.value.autoTurnInterval,
  (val) => {
    customValue.value = val
  },
)

watch(activeScopeTab, () => {
  customValue.value = currentTargetSettings.value.autoTurnInterval
})

watch(
  () => props.open,
  (open) => {
    if (open) {
      activeScopeTab.value = 'comic'
    }
  },
)

function selectPreset(val: number) {
  currentTargetSettings.value.autoTurnInterval = val
  customValue.value = val
}

function enableCustom() {
  if (!isCustomInterval.value) {
    if ((AUTO_TURN_INTERVALS as readonly number[]).includes(customValue.value)) {
      customValue.value = DEFAULT_CUSTOM_AUTO_TURN_INTERVAL_SECONDS
    }
    currentTargetSettings.value.autoTurnInterval = customValue.value
  }
  nextTick(() => {
    customInputRef.value?.focus()
    customInputRef.value?.select()
  })
}

function onCustomInput(event: Event) {
  const target = event.target as HTMLInputElement
  const num = parseInt(target.value, 10)
  if (
    !Number.isNaN(num) &&
    num >= MIN_AUTO_TURN_INTERVAL_SECONDS &&
    num <= MAX_AUTO_TURN_INTERVAL_SECONDS
  ) {
    currentTargetSettings.value.autoTurnInterval = num
    customValue.value = num
  }
}

function onCustomBlur() {
  if (!customValue.value || customValue.value < MIN_AUTO_TURN_INTERVAL_SECONDS) {
    customValue.value = MIN_AUTO_TURN_INTERVAL_SECONDS
  } else if (customValue.value > MAX_AUTO_TURN_INTERVAL_SECONDS) {
    customValue.value = MAX_AUTO_TURN_INTERVAL_SECONDS
  }
  currentTargetSettings.value.autoTurnInterval = customValue.value
  if (customInputRef.value) {
    customInputRef.value.value = String(customValue.value)
  }
}
</script>

<template>
  <Modal :open="props.open" title="阅读设置" variant="reader" size="lg" @cancel="emit('close')">
    <div class="flex flex-col">
      <!-- 作用域分段切换胶囊 -->
      <div
        class="grid grid-cols-2 gap-2 mb-3 p-1 bg-reader-surface-strong rounded-2 border border-reader-line"
        role="tablist"
        aria-label="排版生效范围"
      >
        <button
          type="button"
          role="tab"
          class="scope-tab-btn flex items-center justify-center gap-2 min-h-control-sm py-1.5 px-3 rounded-1 border border-transparent bg-transparent text-reader-muted font-body text-sm font-medium cursor-pointer"
          :class="{ 'is-active': activeScopeTab === 'comic' }"
          :aria-selected="activeScopeTab === 'comic'"
          :autofocus="activeScopeTab === 'comic'"
          @click="activeScopeTab = 'comic'"
        >
          <AppIcon name="book-open" size="xs" />
          <span>本作偏好</span>
          <span
            class="scope-status-tag reader-pill-badge font-body text-caption rounded-1 border"
            :class="
              activeComicIsStrip
                ? 'is-strip'
                : hasActiveOverride
                  ? 'is-override'
                  : 'bg-reader-surface text-reader-muted border-reader-line-soft'
            "
          >
            <span>{{
              activeComicIsStrip ? '条漫' : hasActiveOverride ? '已自定义' : '跟随全局'
            }}</span>
          </span>
        </button>

        <button
          type="button"
          role="tab"
          class="scope-tab-btn flex items-center justify-center gap-2 min-h-control-sm py-1.5 px-3 rounded-1 border border-transparent bg-transparent text-reader-muted font-body text-sm font-medium cursor-pointer"
          :class="{ 'is-active': activeScopeTab === 'global' }"
          :aria-selected="activeScopeTab === 'global'"
          :autofocus="activeScopeTab === 'global'"
          @click="activeScopeTab = 'global'"
        >
          <AppIcon name="globe" size="xs" />
          <span>全局默认</span>
        </button>
      </div>

      <!-- 作用域上下文提示横幅 -->
      <div
        v-if="activeScopeTab === 'comic'"
        class="scope-hint-banner flex max-xs:flex-col items-center max-xs:items-start justify-between gap-3 py-2.5 px-3.5 rounded-2 bg-reader-surface border border-reader-line-soft text-xs text-reader-muted mb-3"
        :class="{ 'is-override': hasActiveOverride }"
      >
        <div class="flex items-center flex-wrap gap-2">
          <strong class="text-reader-ink font-semibold whitespace-nowrap">
            {{
              activeComicIsStrip
                ? '〔 条漫专属长卷 〕'
                : hasActiveOverride
                  ? '〔 本作专属偏好 〕'
                  : '〔 继承全局默认 〕'
            }}
          </strong>
          <span class="text-reader-muted leading-snug">
            {{
              activeComicIsStrip
                ? '已智能应用条漫无缝拼接与宽度适配，不改变全局默认。'
                : hasActiveOverride
                  ? '当前正在使用针对本作单独定制的排版，不影响其他漫画。'
                  : '本作尚未保存独立设置。在此调节将立即为本书创建专属偏好。'
            }}
          </span>
        </div>
        <AppButton
          v-if="isInheritingGlobal"
          variant="soft"
          size="xs"
          theme="reader"
          class="whitespace-nowrap shrink-0"
          @click="activeScopeTab = 'global'"
        >
          <span>去改全站默认</span>
          <template #suffix>
            <AppIcon name="arrow-right" size="xs" />
          </template>
        </AppButton>
      </div>

      <div
        v-else
        class="scope-hint-banner is-global flex max-xs:flex-col items-center max-xs:items-start justify-between gap-3 py-2.5 px-3.5 rounded-2 bg-reader-surface border border-reader-line-soft text-xs text-reader-muted mb-3"
      >
        <div class="flex items-center flex-wrap gap-2">
          <strong class="text-reader-ink font-semibold whitespace-nowrap"
            >〔 全局默认基线 〕</strong
          >
          <span class="text-reader-muted leading-snug">
            此处设置将作为所有未单独自定义漫画的默认排版（新收录漫画自动继承）。
          </span>
        </div>
      </div>

      <div class="pt-3 pb-4 border-t border-reader-line-soft">
        <h3 class="font-body text-xs tracking-[0.08em] text-reader-muted mb-3">阅读模式</h3>
        <div class="grid grid-cols-3 max-sm:grid-cols-1 gap-3">
          <button
            v-for="option in MODE_OPTIONS"
            :key="option.value"
            class="mode-card grid gap-1 p-3 border border-reader-line rounded-2 bg-reader-surface text-reader-ink text-left cursor-pointer transition-colors hover-only:hover:border-reader-line-strong hover-only:hover:bg-reader-surface-hover"
            type="button"
            :aria-pressed="currentTargetSettings.mode === option.value"
            @click="currentTargetSettings.mode = option.value"
          >
            <strong class="text-sm">{{ option.label }}</strong>
            <small class="text-reader-muted leading-[1.45]">{{ option.hint }}</small>
          </button>
        </div>
      </div>

      <div
        v-if="currentTargetSettings.mode === 'vertical-continuous'"
        class="py-4 border-t border-reader-line-soft"
      >
        <div class="flex max-sm:flex-wrap items-center justify-between gap-4">
          <div class="flex-1 min-w-0">
            <h3 class="font-body text-xs tracking-[0.08em] text-reader-muted mb-1">无缝长卷拼接</h3>
            <p class="max-w-[36ch] text-reader-muted text-xs leading-normal">
              {{
                currentTargetSettings.seamless
                  ? '已消除页间黑缝与阴影，自动将切片画卷咬合为连续条漫'
                  : '保留页面间距、底色与行内页码指示'
              }}
            </p>
          </div>
          <button
            class="switch"
            type="button"
            role="switch"
            :aria-checked="currentTargetSettings.seamless"
            :aria-label="currentTargetSettings.seamless ? '关闭无缝长卷拼接' : '开启无缝长卷拼接'"
            @click="currentTargetSettings.seamless = !currentTargetSettings.seamless"
          />
        </div>
      </div>

      <div
        class="py-4 border-t border-reader-line-soft"
        :class="{ 'is-disabled-group': isCurrentSeamlessStrip }"
      >
        <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 class="font-body text-xs tracking-[0.08em] text-reader-muted">每屏页数</h3>
          <span
            v-if="isCurrentSeamlessStrip"
            class="reader-pill-badge font-body text-xs text-reader-accent bg-accent-soft rounded-1 tracking-[0.04em]"
          >
            <span>条漫已锁定单页</span>
          </span>
        </div>
        <div class="segmented flex flex-wrap gap-2">
          <button
            v-for="count in pagesPerViewOptions"
            :key="count"
            type="button"
            :disabled="isCurrentSeamlessStrip"
            :aria-pressed="currentTargetSettings.pagesPerView === count"
            @click="currentTargetSettings.pagesPerView = count"
          >
            {{ count }} 页
          </button>
        </div>
      </div>

      <div v-if="isPagedMode" class="py-4 border-t border-reader-line-soft">
        <div class="flex max-sm:flex-wrap items-center justify-between gap-4">
          <div class="flex-1 min-w-0">
            <h3 class="font-body text-xs tracking-[0.08em] text-reader-muted mb-1">自动切换</h3>
            <p class="max-w-[36ch] text-reader-muted text-xs leading-normal">
              {{
                currentTargetSettings.autoTurn
                  ? `每 ${currentTargetSettings.autoTurnInterval} 秒切到下一屏`
                  : '开启后按设定间隔自动翻到下一屏'
              }}
            </p>
          </div>
          <button
            class="switch"
            type="button"
            role="switch"
            :aria-checked="currentTargetSettings.autoTurn"
            :aria-label="currentTargetSettings.autoTurn ? '关闭自动切换' : '开启自动切换'"
            @click="currentTargetSettings.autoTurn = !currentTargetSettings.autoTurn"
          />
        </div>

        <div
          v-if="currentTargetSettings.autoTurn"
          class="segmented auto-turn-options flex flex-wrap gap-2 mt-3"
        >
          <button
            v-for="option in AUTO_TURN_OPTIONS"
            :key="option.value"
            type="button"
            :aria-pressed="
              !isCustomInterval && currentTargetSettings.autoTurnInterval === option.value
            "
            @click="selectPreset(option.value)"
          >
            {{ option.label }}
          </button>

          <button
            v-if="!isCustomInterval"
            type="button"
            class="custom-chip-btn"
            aria-label="自定义自动翻页秒数"
            @click="enableCustom"
          >
            自定义…
          </button>

          <div
            v-else
            class="custom-interval-pill inline-flex items-center gap-1 min-h-control-md px-2 border border-accent rounded-2 text-reader-ink text-sm"
            :class="{ 'is-active': isCustomInterval }"
          >
            <input
              ref="customInputRef"
              v-model.number="customValue"
              type="number"
              :min="MIN_AUTO_TURN_INTERVAL_SECONDS"
              :max="MAX_AUTO_TURN_INTERVAL_SECONDS"
              step="1"
              class="custom-interval-input w-[2.8rem] h-[calc(var(--control-md)-0.5rem)] py-0 px-1 border rounded-1 bg-reader-bg text-reader-ink font-mono text-sm text-center outline-none"
              aria-label="自定义翻页间隔秒数"
              @input="onCustomInput"
              @blur="onCustomBlur"
              @keydown.enter="onCustomBlur"
            />
            <span class="text-sm text-reader-ink">秒</span>
          </div>
        </div>
      </div>

      <div
        v-if="
          currentTargetSettings.mode === 'horizontal' ||
          (currentTargetSettings.mode === 'vertical-paged' &&
            currentTargetSettings.pagesPerView >= 2)
        "
        class="py-4 border-t border-reader-line-soft"
      >
        <h3 class="font-body text-xs tracking-[0.08em] text-reader-muted mb-3">
          {{
            currentTargetSettings.mode === 'horizontal'
              ? '横向阅读方向'
              : currentTargetSettings.pagesPerView > 2
                ? '多页排版流向'
                : '双页排版流向'
          }}
        </h3>
        <div class="segmented flex flex-wrap gap-2">
          <button
            type="button"
            :aria-pressed="currentTargetSettings.direction === 'ltr'"
            @click="currentTargetSettings.direction = 'ltr'"
          >
            <span>{{ currentTargetSettings.mode === 'horizontal' ? '左' : '左起' }}</span>
            <AppIcon name="arrow-right" size="xs" />
            <span>{{
              currentTargetSettings.mode === 'horizontal'
                ? '右'
                : currentTargetSettings.pagesPerView > 2
                  ? '（1..4）'
                  : '（1 | 2）'
            }}</span>
          </button>
          <button
            type="button"
            :aria-pressed="currentTargetSettings.direction === 'rtl'"
            @click="currentTargetSettings.direction = 'rtl'"
          >
            <span>{{ currentTargetSettings.mode === 'horizontal' ? '右' : '右起' }}</span>
            <AppIcon name="arrow-left" size="xs" />
            <span>{{
              currentTargetSettings.mode === 'horizontal'
                ? '左（日漫）'
                : currentTargetSettings.pagesPerView > 2
                  ? '（4..1 日漫）'
                  : '（2 | 1 日漫）'
            }}</span>
          </button>
        </div>
      </div>

      <div
        class="py-4 border-t border-reader-line-soft"
        :class="{ 'is-disabled-group': isFitDisabled }"
      >
        <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 class="font-body text-xs tracking-[0.08em] text-reader-muted">图片适配</h3>
          <span
            v-if="isFitDisabled"
            class="reader-pill-badge font-body text-xs text-reader-accent bg-accent-soft rounded-1 tracking-[0.04em]"
          >
            <span>{{ isPagedMode ? '翻页已锁定整页入目' : '条漫已锁定适应宽度' }}</span>
          </span>
        </div>
        <p v-if="isFitDisabled" class="text-reader-muted text-xs leading-normal mb-2">
          {{
            isPagedMode
              ? '翻页模式自动保持整页完整入目，避免产生单屏内垂直滚动。'
              : '条漫长卷已锁定适应宽度，消除横向黑边。'
          }}
        </p>
        <div class="segmented flex flex-wrap gap-2">
          <button
            v-for="option in FIT_OPTIONS"
            :key="option.value"
            type="button"
            :disabled="isFitDisabled"
            :aria-pressed="
              isPagedMode
                ? option.value === 'height'
                : isCurrentSeamlessStrip
                  ? option.value === 'width'
                  : currentTargetSettings.fit === option.value
            "
            @click="currentTargetSettings.fit = option.value"
          >
            {{ option.label }}
          </button>
        </div>
      </div>

      <div
        v-if="activeScopeTab === 'comic'"
        class="clarity-setting-group py-4 border-t border-reader-line-soft"
      >
        <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 class="font-body text-xs tracking-[0.08em] text-reader-muted">画页清晰度增强</h3>
          <span
            class="reader-pill-badge font-body text-xs text-reader-muted bg-reader-surface-strong border border-reader-line-strong rounded-1 tracking-[0.03em]"
          >
            <span>仅本作独立 · 不脱离全局排版</span>
          </span>
        </div>
        <div class="segmented flex flex-wrap gap-2" role="group" aria-label="画页清晰度增强">
          <button
            v-for="option in availableClarityOptions"
            :key="option.value"
            type="button"
            :data-level="option.value"
            :aria-label="option.value === 'ai' ? '画页高清修复' : undefined"
            :aria-pressed="effectiveClarityLevel === option.value"
            @click="selectClarity(option.value)"
          >
            <AppIcon v-if="option.value === 'ai'" name="upscale" size="xs" />
            <span>{{ option.label }}</span>
          </button>
        </div>
        <p
          class="clarity-setting-desc text-reader-muted text-xs leading-normal mt-2 font-body"
          aria-live="polite"
        >
          {{ clarityDescription }}
        </p>
      </div>
    </div>

    <template #footer>
      <div class="flex w-full flex-wrap justify-between items-center gap-3">
        <p class="text-reader-muted font-mono text-xs tracking-[0.04em]">
          {{
            activeScopeTab === 'comic'
              ? isInheritingGlobal
                ? '修改将为本作创建专属设置'
                : '修改已自动保存至本作'
              : '修改将实时更新全站默认'
          }}
        </p>
        <div class="flex items-center gap-3">
          <AppButton
            v-if="activeScopeTab === 'comic'"
            variant="ghost"
            theme="reader"
            size="sm"
            type="button"
            :disabled="isInheritingGlobal"
            @click="revertToGlobal"
          >
            恢复跟随全局
          </AppButton>
          <AppButton
            v-else
            variant="ghost"
            theme="reader"
            size="sm"
            type="button"
            @click="resetGlobalBaseline"
          >
            恢复出厂默认
          </AppButton>
          <AppButton
            variant="primary"
            theme="reader"
            size="sm"
            type="button"
            @click="emit('close')"
          >
            完成
          </AppButton>
        </div>
      </div>
    </template>
  </Modal>
</template>

<style scoped>
/* 作用域切换按钮：含 --mix() 悬停底色、阴影激活态与精确过渡属性 */
.scope-tab-btn {
  white-space: nowrap;
  transition:
    color var(--duration-1) var(--ease-out),
    background-color var(--duration-1) var(--ease-out),
    border-color var(--duration-1) var(--ease-out),
    box-shadow var(--duration-1) var(--ease-out);
}

@media (width <= 480px) {
  .scope-tab-btn {
    gap: var(--space-1);
    padding-inline: var(--space-2);
    font-size: var(--text-xs);
  }
}

@media (hover: hover) {
  .scope-tab-btn:hover {
    color: var(--reader-ink);
    background-color: --mix(var(--reader-ink), 6%);
  }
}

.scope-tab-btn.is-active {
  color: var(--reader-ink);
  background-color: var(--reader-bg);
  box-shadow: 0 1px 4px var(--reader-scrim);
  border-color: var(--reader-line-strong);
}

.scope-status-tag.is-strip {
  --_tag-tone: var(--reader-accent);
}

.scope-status-tag.is-override {
  --_tag-tone: var(--reader-warning);
}

.scope-status-tag.is-strip,
.scope-status-tag.is-override {
  background-color: --mix(var(--_tag-tone), 18%);
  color: var(--_tag-tone);
  border-color: --mix(var(--_tag-tone), 35%);
}

.scope-hint-banner.is-override {
  border-color: --mix(var(--warning), 30%);
}

.scope-hint-banner.is-global {
  border-color: --mix(var(--accent), 30%);
}

.reader-pill-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  white-space: nowrap;
  line-height: 1;
  padding: var(--space-1-5) var(--space-2-5);
}

.scope-status-tag.reader-pill-badge {
  padding: var(--space-1) var(--space-2);
}

.reader-pill-badge > span {
  text-box: trim-both cap alphabetic;
}

/* 暗室开关控件（含 ::before / ::after 轨道滑块与减弱动效回退） */
.switch {
  position: relative;
  flex: none;
  width: var(--control-md);
  height: var(--control-md);
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  cursor: pointer;
}

.switch::before {
  content: '';
  position: absolute;
  top: 50%;
  left: 0;
  width: 100%;
  height: 1.5rem;
  translate: 0 -50%;
  border: 1px solid var(--reader-line-strong);
  border-radius: var(--radius-pill);
  background: var(--reader-surface-strong);
  transition:
    background-color var(--duration-2) var(--ease-out),
    border-color var(--duration-2) var(--ease-out);
}

.switch::after {
  content: '';
  position: absolute;
  top: 50%;
  left: var(--space-1);
  width: var(--space-4);
  height: var(--space-4);
  translate: 0 -50%;
  border-radius: 50%;
  background: var(--reader-muted);
  transition:
    translate var(--duration-2) var(--ease-out),
    background-color var(--duration-2) var(--ease-out);
}

.switch[aria-checked='true']::before {
  border-color: var(--accent);
  background: var(--accent);
}

.switch[aria-checked='true']::after {
  translate: calc(var(--control-md) - var(--space-4) - 2 * var(--space-1)) -50%;
  background: var(--accent-contrast);
}

.switch:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
  .switch::after {
    transition: background-color var(--duration-1) var(--ease-out);
  }
}

.mode-card[aria-pressed='true'] {
  border-color: var(--accent);
  background-color: --mix(var(--accent), 20%);
}

/* 分段按钮状态矩阵（5 组共用，统一暗室高对比选中/悬停/焦环） */
.segmented button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-width: var(--control-md);
  min-height: var(--control-md);
  padding: var(--space-1) var(--space-3);
  border: 1px solid var(--reader-line);
  border-radius: var(--radius-2);
  background: var(--reader-surface-strong);
  color: var(--reader-ink);
  font-size: var(--text-sm);
  cursor: pointer;
  transition:
    border-color var(--duration-1) var(--ease-out),
    background-color var(--duration-1) var(--ease-out);
}

.segmented button:focus-visible {
  outline: 2px solid var(--reader-accent);
  outline-offset: 2px;
}

@media (hover: hover) {
  .segmented button:not([aria-pressed='true']):not(:disabled):not(.custom-chip-btn):hover {
    border-color: var(--reader-line-strong);
    background: var(--reader-surface-hover);
  }
}

.segmented button[aria-pressed='true'] {
  border-color: var(--reader-accent);
  background: --mix(var(--reader-accent), 20%);
  font-weight: 600;
}

.is-disabled-group .segmented button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.clarity-setting-group .segmented button[data-level='off'][aria-pressed='true'] {
  border-color: --mix(var(--reader-ink), 42%);
  background: var(--reader-surface-hover);
}

.segmented button.custom-chip-btn {
  border: 1px dashed var(--reader-line-strong);
  color: var(--reader-muted);
  transition:
    border-color var(--duration-1) var(--ease-out),
    color var(--duration-1) var(--ease-out),
    background-color var(--duration-1) var(--ease-out);
}

@media (hover: hover) {
  .segmented button.custom-chip-btn:hover {
    border-color: var(--accent);
    color: var(--reader-ink);
    background-color: --mix(var(--accent), 12%, var(--reader-surface-strong));
  }
}

.custom-interval-pill {
  background-color: --mix(var(--accent), 20%);
}

.custom-interval-input {
  border-color: --mix(var(--accent), 60%, var(--reader-line));
}

.custom-interval-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px --mix(var(--accent), 30%);
}
</style>
