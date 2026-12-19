<script setup lang="ts">
/**
 * @file FileStagingDropZone.vue
 * @description 画卷文件暂存区与本地路径扫描双模输入组件。
 *
 * 领域概念（GLOSSARY.md）：
 * 画卷文件暂存区（Staged File Rack / File Staging Drop Zone）
 * 统一收敛追加页面、重新装订与自建工坊中的图片拖拽暂存、多图选单与服务器路径输入。
 */

import { computed } from 'vue'
import SegmentedTabs, { type TabItem } from '@/components/SegmentedTabs.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'

const modeModel = defineModel<'upload' | 'path'>('mode', { default: 'upload' })
const filesModel = defineModel<File[]>('files', { default: () => [] })
const serverPathModel = defineModel<string>('serverPath', { default: '' })

const props = withDefaults(
  defineProps<{
    /** 是否处于提交/上传禁用状态 */
    disabled?: boolean
    /** 是否正处于文件拖拽悬停中 */
    isOverDropZone?: boolean
    /** 打开文件选择对话框回调 */
    openFileDialog?: () => void
    /** 拖拽区主文案 */
    prompt?: string
    /** 格式提示文案 */
    hint?: string
    /** 本地路径输入框占位符 */
    pathPlaceholder?: string
    /** 本地路径输入框标签 */
    pathLabel?: string
    /** 是否展示双模切换 Tab */
    showTabs?: boolean
  }>(),
  {
    disabled: false,
    isOverDropZone: false,
    openFileDialog: undefined,
    prompt: '点击选择画页，或将图片/PDF批量拖拽到此处',
    hint: '支持 JPG, PNG, WebP, GIF, AVIF 及 PDF 漫画（无损抽取与智能分话）',
    pathPlaceholder: '如：/app/data/comics/tiya 或 /storage/manga.pdf',
    pathLabel: '服务器本地目录或单文件 PDF 路径',
    showTabs: true,
  },
)

const emit = defineEmits<{
  clear: []
}>()

const modeTabs: TabItem<'upload' | 'path'>[] = [
  { key: 'upload', label: '网页多图上传' },
  { key: 'path', label: '服务器本地路径扫描' },
]

const stagedSummary = computed(() => {
  const count = filesModel.value.length
  if (count === 0) return ''
  const first = filesModel.value[0]?.name || ''
  const last = filesModel.value[count - 1]?.name || ''
  return `已就绪 ${count} 张画页（首尾：${first} ~ ${last}）`
})

function onDropZoneClick() {
  if (props.disabled) return
  props.openFileDialog?.()
}

function onDropZoneKeydown(event: KeyboardEvent) {
  // 忽略长按重复连发，避免一次长按弹出多个文件选择对话框
  if (event.repeat) return
  onDropZoneClick()
}

function handleClear() {
  filesModel.value = []
  emit('clear')
}
</script>

<template>
  <div class="file-staging-drop-zone flex flex-col gap-3">
    <div v-if="showTabs" class="mode-tabs-wrapper mb-1">
      <SegmentedTabs v-model="modeModel" :items="modeTabs" size="sm" />
    </div>

    <!-- 模式一：网页多图上传 -->
    <div v-if="modeModel === 'upload'" class="flex flex-col gap-2.5">
      <div
        class="drop-zone flex flex-col items-center justify-center gap-2 min-h-36 py-fluid-6 px-4 border-2 border-dashed border-line-strong rounded-3 cursor-pointer text-center"
        role="button"
        :tabindex="disabled ? -1 : 0"
        :aria-disabled="disabled ? 'true' : undefined"
        aria-label="点击选择画页，或将图片批量拖拽到此处"
        :class="{ 'is-dragover': isOverDropZone, 'is-disabled': disabled }"
        @click="onDropZoneClick"
        @keydown.enter.prevent="onDropZoneKeydown"
        @keydown.space.prevent="onDropZoneKeydown"
      >
        <AppIcon name="upload" size="2xl" />
        <p class="drop-prompt m-0 text-sm font-medium text-ink-0">{{ prompt }}</p>
        <span class="drop-hint text-xs text-ink-2">{{ hint }}</span>
      </div>

      <slot name="summary" :files="filesModel" :clear="handleClear">
        <div
          v-if="filesModel.length > 0"
          class="file-summary paper-card flex-between gap-3 py-2 px-3"
        >
          <span class="text-xs text-ink-1 truncate" :title="stagedSummary">
            已就绪
            <strong class="font-semibold text-accent-strong">{{ filesModel.length }}</strong>
            张画页（首尾：{{ filesModel[0]?.name }} ~
            {{ filesModel[filesModel.length - 1]?.name }}）
          </span>
          <AppButton
            variant="ghost"
            size="xs"
            type="button"
            :disabled="disabled"
            @click.stop="handleClear"
          >
            清空
          </AppButton>
        </div>
      </slot>
    </div>

    <!-- 模式二：服务器本地路径扫描 -->
    <div v-else class="flex flex-col gap-3">
      <div class="field-group">
        <label class="form-label" for="staging-server-path">{{ pathLabel }}</label>
        <input
          id="staging-server-path"
          v-model="serverPathModel"
          class="field-input"
          type="text"
          :placeholder="pathPlaceholder"
          :disabled="disabled"
        />
      </div>
      <slot name="path-guide" />
    </div>
  </div>
</template>

<style scoped>
/* 拖拽区 --mix 底色、交互态与减弱动效降级留在 scoped */
.drop-zone {
  background: --mix(var(--paper-0), 65%);
  transition:
    border-color var(--duration-1) var(--ease-out),
    background-color var(--duration-1) var(--ease-out),
    transform var(--duration-1) var(--ease-out);
}

.drop-zone:hover {
  border-color: var(--accent);
  background: --mix(var(--paper-0), 90%);
}

.drop-zone.is-dragover {
  border-color: var(--accent);
  background: var(--accent-soft);
  transform: scale(0.99);
}

.drop-zone.is-disabled {
  opacity: 0.6;
  cursor: not-allowed;
  pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
  .drop-zone {
    transition:
      border-color var(--duration-1) var(--ease-out),
      background-color var(--duration-1) var(--ease-out);
  }

  .drop-zone.is-dragover {
    transform: none;
  }
}
</style>
