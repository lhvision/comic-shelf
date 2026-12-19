<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import Modal from '@/components/Modal.vue'
import AppButton from '@/components/AppButton.vue'
import AppDropdown, { type DropdownOption } from '@/components/AppDropdown.vue'
import AppProgressBar from '@/components/AppProgressBar.vue'
import FileStagingDropZone from '@/components/form/FileStagingDropZone.vue'
import { useUploadQueue } from '@/composables/useUploadQueue'
import { useFileStaging } from '@/composables/useFileStaging'
import { api } from '@/api/client'
import { useToast } from '@/composables/useToast'
import { useSystemEvents } from '@/composables/useSystemEvents'
import { buildChapterDropdownOptions, filterChapterDropdownOptions } from '@/utils/chapterSearch'
import type { ComicMeta } from '@/types'

const open = defineModel<boolean>('open', { default: false })

const props = withDefaults(
  defineProps<{
    meta: ComicMeta
    initialChapterId?: string
    initialAppendType?: 'current' | 'new'
  }>(),
  {
    initialChapterId: '',
    initialAppendType: 'current',
  },
)

const emit = defineEmits<{
  cancel: []
  appended: []
}>()

const { toast } = useToast()
const { broadcastLocalChange } = useSystemEvents()
const { isUploading, progress, completedCount, totalCount, uploadFiles } = useUploadQueue()

const mode = ref<'upload' | 'path'>('upload')
const appendType = ref<'current' | 'new'>('current')
const selectedChapterId = ref('')
const newChapterTitle = ref('')
const serverPath = ref('')
const submitting = ref(false)

const dropZoneEl = useTemplateRef<HTMLElement>('dropZoneEl')

const {
  files: selectedFiles,
  isOverDropZone,
  openFileDialog,
} = useFileStaging({
  allowPdf: true,
  deduplicate: false,
  notifyIgnored: true,
  disabled: submitting,
  dropZoneRef: dropZoneEl,
})

watch(
  open,
  (isOpen) => {
    if (isOpen) {
      appendType.value = props.initialAppendType || 'current'
      selectedChapterId.value = props.initialChapterId || props.meta.chapters?.[0]?.id || ''
      newChapterTitle.value = props.meta.chapters?.length
        ? `第 ${props.meta.chapters.length + 1} 话`
        : '第 2 话'
      serverPath.value = ''
      selectedFiles.value = []
    }
  },
  { immediate: true },
)

function cancelModal() {
  if (submitting.value || isUploading.value) return
  open.value = false
  emit('cancel')
}

const isMulti = computed(() => (props.meta.chapters?.length ?? 0) > 1)

const chapterOptions = computed<DropdownOption<string>[]>(() =>
  buildChapterDropdownOptions(props.meta.chapters, '当前'),
)

function filterChapterOptions(options: DropdownOption<string>[], query: string) {
  return filterChapterDropdownOptions(props.meta.chapters, options, query)
}

async function submit() {
  if (submitting.value || isUploading.value) return
  submitting.value = true
  try {
    const targetChap = appendType.value === 'new' ? '' : selectedChapterId.value
    const newTitle = appendType.value === 'new' ? newChapterTitle.value.trim() : ''

    if (mode.value === 'upload') {
      if (selectedFiles.value.length === 0) {
        toast('请先选择要上传的图片文件', 'error')
        submitting.value = false
        return
      }

      const uploaded = await uploadFiles(
        props.meta.source_id,
        selectedFiles.value,
        targetChap,
        newTitle,
        {
          source: props.meta.source,
        },
      )
      if (!uploaded) return
      broadcastLocalChange({
        action: 'update_pages',
        source: props.meta.source,
        source_id: props.meta.source_id,
        timestamp: Date.now(),
      })
      toast(`已成功追加 ${selectedFiles.value.length} 页`, 'info')
      emit('appended')
    } else {
      if (!serverPath.value.trim()) {
        toast('请输入服务器本地目录路径', 'error')
        submitting.value = false
        return
      }

      await api.appendPages(props.meta.source, props.meta.source_id, {
        server_path: serverPath.value.trim(),
        target_chapter: targetChap,
        new_chapter_title: newTitle,
      })
      broadcastLocalChange({
        action: 'update_pages',
        source: props.meta.source,
        source_id: props.meta.source_id,
        timestamp: Date.now(),
      })
      toast('已成功从本地目录增量追加页面', 'info')
      emit('appended')
    }
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <Modal
    v-model:open="open"
    title="增量追加页面 / 章节"
    :prevent-close="submitting || isUploading"
    @cancel="cancelModal"
  >
    <div class="grid grid-cols-1 gap-4">
      <div class="grid gap-2">
        <label class="form-label">追加目标位置</label>
        <div class="grid-2">
          <label class="radio-card" :class="{ 'is-active': appendType === 'current' }">
            <input
              v-model="appendType"
              type="radio"
              value="current"
              :autofocus="appendType === 'current'"
            />
            <div>
              <strong>追加至已有章节 / 末尾</strong>
              <p class="radio-desc">
                {{
                  isMulti
                    ? '追加到指定的已有话末尾'
                    : `当前已有 ${meta.page_count} 页，新页面从第 ${meta.page_count + 1} 页起顺延`
                }}
              </p>
            </div>
          </label>

          <label class="radio-card" :class="{ 'is-active': appendType === 'new' }">
            <input
              v-model="appendType"
              type="radio"
              value="new"
              :autofocus="appendType === 'new'"
            />
            <div>
              <strong>创建并追加为新一话</strong>
              <p class="radio-desc">
                将这批图片作为《{{ meta.title }}》的新章节（第
                {{ (meta.chapters?.length || 1) + 1 }} 话）
              </p>
            </div>
          </label>
        </div>
      </div>

      <div v-if="appendType === 'current' && isMulti" class="field-group">
        <span id="select-chap-label" class="form-label">选择目标章节</span>
        <AppDropdown
          v-model="selectedChapterId"
          :options="chapterOptions"
          block
          size="md"
          searchable
          search-placeholder="搜索话号或标题…"
          empty-text="未找到匹配章节"
          :filter-options="filterChapterOptions"
          trigger-id="select-chap"
          aria-labelledby="select-chap-label"
          :disabled="submitting || isUploading"
        />
      </div>

      <div v-if="appendType === 'new'">
        <label class="form-label" for="new-chap-title">新章节标题</label>
        <input
          id="new-chap-title"
          v-model="newChapterTitle"
          class="field-input"
          type="text"
          placeholder="如：第 2 话 / 最终回"
        />
      </div>

      <div ref="dropZoneEl">
        <FileStagingDropZone
          v-model:mode="mode"
          v-model:files="selectedFiles"
          v-model:server-path="serverPath"
          :is-over-drop-zone="isOverDropZone"
          :open-file-dialog="() => openFileDialog()"
          :disabled="submitting || isUploading"
          prompt="点击选择画页，或将图片/PDF拖拽到此处"
          hint="支持 JPG, PNG, WebP 及 PDF 漫画文件（无损解包与章节追加）"
          path-placeholder="如：/storage/comics/vol2.pdf 或 /app/data/manga/vol2"
          path-label="服务器本地路径（支持目录或单文件 PDF）"
        >
          <template #path-guide>
            <p class="path-hint">
              指定包含图片/PDF的文件夹，或直接指定单文件 .pdf 路径，系统将自动无损解包并依序追加。
            </p>
          </template>
        </FileStagingDropZone>
      </div>

      <div v-if="isUploading" class="upload-progress-card">
        <div class="progress-info">
          <span>正在推送到书库…</span>
          <span>{{ completedCount }} / {{ totalCount }} 页（{{ progress }}%）</span>
        </div>
        <AppProgressBar
          :value="progress"
          :max="100"
          variant="track"
          color="accent"
          animated
          label="画页推送进度"
        />
      </div>
    </div>

    <template #footer>
      <AppButton
        variant="ghost"
        size="md"
        :disabled="submitting || isUploading"
        @click="cancelModal"
      >
        取消
      </AppButton>
      <AppButton
        variant="primary"
        size="md"
        :loading="submitting || isUploading"
        :disabled="
          (mode === 'upload' && selectedFiles.length === 0) ||
          (mode === 'path' && !serverPath.trim()) ||
          submitting ||
          isUploading
        "
        @click="submit"
      >
        {{ submitting || isUploading ? '正在追加…' : '确认追加' }}
      </AppButton>
    </template>
  </Modal>
</template>
