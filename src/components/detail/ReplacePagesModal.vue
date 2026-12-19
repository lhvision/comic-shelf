<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { tryOnScopeDispose } from '@vueuse/core'
import Modal from '@/components/Modal.vue'
import AppButton from '@/components/AppButton.vue'
import AppDropdown, { type DropdownOption } from '@/components/AppDropdown.vue'
import AppIcon from '@/components/AppIcon.vue'
import FileStagingDropZone from '@/components/form/FileStagingDropZone.vue'
import { api } from '@/api/client'
import { parseCompositeChapterNumber, useFileStaging } from '@/composables/useFileStaging'
import { useToast } from '@/composables/useToast'
import { useSystemEvents } from '@/composables/useSystemEvents'
import { filterChapterItems } from '@/utils/chapterSearch'
import type { ComicMeta } from '@/types'

const props = withDefaults(
  defineProps<{
    open: boolean
    meta: ComicMeta
    initialChapterId?: string
  }>(),
  {
    initialChapterId: '',
  },
)

const emit = defineEmits<{
  cancel: []
  replaced: []
}>()

const { toast } = useToast()
const { broadcastLocalChange } = useSystemEvents()

const mode = ref<'upload' | 'path'>('upload')

const replaceScope = ref<'full' | 'chapter'>('full')
const selectedChapterId = ref('')
const serverPath = ref('')
const submitting = ref(false)
const ackReplace = ref(false)
let uploadAbortController: AbortController | null = null

function abortInFlightUpload() {
  if (uploadAbortController) {
    uploadAbortController.abort()
    uploadAbortController = null
  }
}

const dropZoneEl = useTemplateRef<HTMLElement>('dropZoneEl')

const {
  files: selectedFiles,
  isOverDropZone,
  openFileDialog,
} = useFileStaging({
  allowPdf: true,
  deduplicate: true,
  notifyIgnored: true,
  disabled: submitting,
  dropZoneRef: dropZoneEl,
})

function cancelModal() {
  if (submitting.value) return
  emit('cancel')
}

tryOnScopeDispose(abortInFlightUpload)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      abortInFlightUpload()
      mode.value = 'upload'
      if (props.initialChapterId) {
        replaceScope.value = 'chapter'
        selectedChapterId.value = props.initialChapterId
      } else {
        replaceScope.value =
          props.meta.chapters && props.meta.chapters.length >= 1 ? 'chapter' : 'full'
        selectedChapterId.value = props.meta.chapters?.[0]?.id || ''
      }
      serverPath.value = ''
      selectedFiles.value = []
      ackReplace.value = false
      submitting.value = false
    }
  },
  { immediate: true },
)

const detectedCompositeChapters = computed(() => {
  if (selectedFiles.value.length === 0) return []
  const set = new Set<number>()
  for (const f of selectedFiles.value) {
    const cnum = parseCompositeChapterNumber(f.name)
    if (cnum !== null) {
      set.add(cnum)
    }
  }
  return Array.from(set).sort((a, b) => a - b)
})

const hasChapters = computed(() => (props.meta.chapters?.length ?? 0) >= 1)
const isMulti = computed(() => (props.meta.chapters?.length ?? 0) > 1)

const chapterById = computed(() => new Map((props.meta.chapters ?? []).map((ch) => [ch.id, ch])))

const chapterOptions = computed<DropdownOption<string>[]>(() =>
  (props.meta.chapters ?? []).map((ch) => ({
    key: ch.id,
    label: `第 ${ch.index} 话：${ch.title}`,
    hint: `现有 ${ch.page_count} 页`,
  })),
)

function filterChapterOptions(options: DropdownOption<string>[], query: string) {
  const byId = chapterById.value
  return filterChapterItems(options, query, (opt) => {
    const ch = byId.get(opt.key)
    return ch ? { index: ch.index, title: ch.title } : { index: -1, title: opt.label }
  })
}

const targetDescription = computed(() => {
  if (hasChapters.value && replaceScope.value === 'chapter') {
    const ch = props.meta.chapters?.find((c) => c.id === selectedChapterId.value)
    return ch ? `第 ${ch.index} 话《${ch.title}》（现有 ${ch.page_count} 页）` : '选定章节'
  }
  return `整本《${props.meta.title}》（现有 ${props.meta.page_count} 页）`
})

const existingPageCount = computed(() => {
  if (hasChapters.value && replaceScope.value === 'chapter') {
    const ch = props.meta.chapters?.find((c) => c.id === selectedChapterId.value)
    return ch?.page_count ?? 0
  }
  return props.meta.page_count ?? 0
})

const pageDelta = computed(() => {
  if (selectedFiles.value.length === 0) return 0
  return selectedFiles.value.length - existingPageCount.value
})

const deltaLabel = computed(() => {
  if (selectedFiles.value.length === 0) return ''
  if (pageDelta.value > 0) return `+${pageDelta.value} 页`
  if (pageDelta.value < 0) return `${pageDelta.value} 页`
  return '页数持平'
})

function onDropzoneTrigger() {
  if (!submitting.value) {
    openFileDialog()
  }
}

async function submit() {
  if (submitting.value) return
  if (mode.value === 'upload') {
    if (selectedFiles.value.length === 0) {
      toast('请先选择要替换的图片文件', 'error')
      return
    }
  } else {
    if (!serverPath.value.trim()) {
      toast('请输入服务器本地目录或图片路径', 'error')
      return
    }
  }

  if (!ackReplace.value) {
    toast('请先勾选确认了解覆盖后果', 'error')
    return
  }

  submitting.value = true
  const controller = new AbortController()
  uploadAbortController = controller

  try {
    const targetChap =
      hasChapters.value && replaceScope.value === 'chapter'
        ? selectedChapterId.value || props.initialChapterId || props.meta.chapters?.[0]?.id || ''
        : ''

    if (mode.value === 'upload') {
      await api.replaceComicPages(
        props.meta.source,
        props.meta.source_id,
        selectedFiles.value,
        targetChap,
        { signal: controller.signal },
      )
      if (controller.signal.aborted) return
      toast(`已成功重新装订 ${selectedFiles.value.length} 页新画页，并开启保护`, 'success')
    } else {
      await api.replaceComicPagesFromPath(
        props.meta.source,
        props.meta.source_id,
        serverPath.value.trim(),
        targetChap,
        { signal: controller.signal },
      )
      if (controller.signal.aborted) return
      toast('已成功从服务器本地路径扫描并完成重新装订，已开启保护', 'success')
    }
    broadcastLocalChange({
      action: 'update_pages',
      source: props.meta.source,
      source_id: props.meta.source_id,
      timestamp: Date.now(),
    })
    emit('replaced')
  } catch (err) {
    if (controller.signal.aborted) return
    toast(err instanceof Error ? err.message : String(err), 'error')
  } finally {
    if (uploadAbortController === controller) {
      uploadAbortController = null
      submitting.value = false
    }
  }
}
</script>

<template>
  <Modal :open="open" title="重新装订画页" :prevent-close="submitting" @cancel="cancelModal">
    <div
      class="grid grid-cols-1 gap-4 transition-opacity"
      :class="submitting && 'pointer-events-none opacity-70'"
    >
      <div
        class="replace-alert flex gap-3 py-3 px-4 bg-paper-2 border border-line rounded-2 text-sm leading-normal"
        role="alert"
      >
        <AppIcon name="archive" size="18" class="shrink-0 text-accent mt-0.5" />
        <div>
          <strong class="block mb-0.5 text-ink-0">重订操作提示</strong>
          <p class="m-0 text-ink-1">
            上传或扫描成功后将用新画页彻底替换
            <span class="text-ink-0 font-medium">{{ targetDescription }}</span>
            的现有内容，旧画页将被完全清除且不可撤销。
            <template v-if="meta.source !== 'local'">
              重新装订后将自动启用<strong class="text-ink-0">重订保护</strong
              >标记，防止远端同步冲掉手动装订的画页。
            </template>
          </p>
        </div>
      </div>

      <div v-if="hasChapters">
        <label class="form-label">装订范围</label>
        <div class="grid-2">
          <label
            class="radio-card"
            :class="{ 'is-active': replaceScope === 'chapter', 'is-disabled': submitting }"
          >
            <input v-model="replaceScope" type="radio" value="chapter" :disabled="submitting" />
            <div>
              <strong>仅重订指定章节</strong>
              <p class="radio-desc">只更新选定话的画页，保留其余章节及目录划分</p>
            </div>
          </label>

          <label
            class="radio-card"
            :class="{ 'is-active': replaceScope === 'full', 'is-disabled': submitting }"
          >
            <input v-model="replaceScope" type="radio" value="full" :disabled="submitting" />
            <div>
              <strong>整部重新装订</strong>
              <p class="radio-desc">
                用这批图片重订整部漫画（支持 1-1.avif 等复合文件名自动切分章节）
              </p>
            </div>
          </label>
        </div>

        <div
          v-if="replaceScope === 'full'"
          class="scope-danger-warn flex items-center gap-2 mt-2 py-2 px-3 rounded-1 text-danger text-xs"
        >
          <AppIcon name="info" size="14" />
          <span v-if="detectedCompositeChapters.length > 1">
            已检测到复合章节文件名（识别出
            {{ detectedCompositeChapters.length }}
            个章节），全量装订将自动切分章节并保留/顺延原有标题。
          </span>
          <span v-else>
            注意：若画页未包含复合章节前缀（如 1-1.avif），整部重新装订将按单卷合并。
          </span>
        </div>
      </div>

      <div v-if="isMulti && replaceScope === 'chapter'" class="field-group">
        <span id="replace-select-chap-label" class="form-label">选择要重订的目标章节</span>
        <AppDropdown
          v-model="selectedChapterId"
          :options="chapterOptions"
          block
          size="md"
          searchable
          search-placeholder="搜索话号或标题…"
          empty-text="未找到匹配章节"
          :filter-options="filterChapterOptions"
          trigger-id="replace-select-chap"
          aria-labelledby="replace-select-chap-label"
          :disabled="submitting"
        />
      </div>

      <div ref="dropZoneEl">
        <div v-if="mode === 'upload'" class="flex-between flex-wrap gap-2 mb-1.5">
          <label class="form-label">装入新画页图片（纯图片，按文件名排序）</label>
          <div
            v-if="selectedFiles.length"
            class="inline-flex items-center gap-1 font-mono text-xs text-ink-1"
          >
            <span>现有 {{ existingPageCount }} 页</span>
            <AppIcon name="arrow-right" size="xs" />
            <span>新装订 {{ selectedFiles.length }} 页</span>
            <span class="font-semibold text-accent ml-1">({{ deltaLabel }})</span>
          </div>
        </div>

        <FileStagingDropZone
          v-model:mode="mode"
          v-model:files="selectedFiles"
          v-model:server-path="serverPath"
          :is-over-drop-zone="isOverDropZone"
          :open-file-dialog="onDropzoneTrigger"
          :disabled="submitting"
          prompt="点击选择画页，或将图片/PDF拖拽到此处"
          hint="支持 JPG, PNG, WebP 及 PDF 漫画文件（无损解包重新装订）"
          path-placeholder="如：/storage/comics/ch1_fixed.pdf 或 /app/data/comics/import-folder"
          path-label="服务器本地路径（支持目录、图片或单文件 PDF）"
        >
          <template #path-guide>
            <p class="path-hint">
              指定服务器上包含画页的文件夹、图片路径或单文件
              .pdf，系统将就地扫描并无损解包重新装订。
            </p>
          </template>
        </FileStagingDropZone>
      </div>

      <label
        class="flex items-center gap-2 min-h-control-md py-1 px-2 rounded-1 text-sm text-ink-0 select-none"
        :class="submitting ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'"
      >
        <input v-model="ackReplace" type="checkbox" class="accent-accent" :disabled="submitting" />
        <span>我已了解：将完全清除原有画页并重新装订，不可撤销。</span>
      </label>
    </div>

    <template #footer>
      <AppButton
        variant="ghost"
        size="md"
        type="button"
        :disabled="submitting"
        @click="cancelModal"
      >
        取消
      </AppButton>
      <AppButton
        :variant="isMulti && replaceScope === 'full' ? 'danger' : 'primary'"
        size="md"
        type="button"
        :loading="submitting"
        :disabled="
          (mode === 'upload' && selectedFiles.length === 0) ||
          (mode === 'path' && !serverPath.trim()) ||
          !ackReplace ||
          submitting
        "
        @click="submit"
      >
        {{
          submitting
            ? '正在重新装订…'
            : isMulti && replaceScope === 'full'
              ? '确认整部重订'
              : '确认重新装订'
        }}
        <template v-if="!submitting && mode === 'upload' && selectedFiles.length">
          （{{ selectedFiles.length }} 页）
        </template>
      </AppButton>
    </template>
  </Modal>
</template>

<style scoped>
/* 双色 --mix 危险提示底色与描边留在 scoped */
.scope-danger-warn {
  background: --mix(var(--danger), 10%, var(--paper-1));
  border: 1px solid --mix(var(--danger), 25%);
}
</style>
