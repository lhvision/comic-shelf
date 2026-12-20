<script setup lang="ts">
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import AppPopover from '@/components/AppPopover.vue'
import { clamp } from '@/utils/math'
import { filterChapterItems } from '@/utils/chapterSearch'
import type { Chapter } from '@/types'

const JUMP_SEGMENT_SIZE = 100
const JUMP_RENDER_LIMIT = 40
const ACTIVE_TOP_CONTEXT_OFFSET = Math.floor(JUMP_RENDER_LIMIT / 3)

/**
 * 超长连载章节切换条的「快速跳话浮层」。
 * - 基于原生 Top Layer `AppPopover` 承载，免受父级 `overflow` 与 `z-index` 截断；
 * - 支持按话号（含「第 N 话」形态）或标题关键词实时过滤，回车直达首条匹配；
 * - 支持按百话自动分段，默认截断为最多 40 条可视项并支持一键展开当前整段。
 */
const props = defineProps<{
  chapters: Chapter[]
  activeIndex: number
  activeId: string | null
}>()

const emit = defineEmits<{ change: [id: string] }>()

const jumpOpen = ref(false)
const jumpQuery = ref('')
const selectedSegment = ref(0)
const segmentExpanded = ref(false)
const searchExpanded = ref(false)
const activeJumpIndex = ref(0)
const jumpInputEl = useTemplateRef<HTMLInputElement>('jumpInputEl')
const jumpListEl = useTemplateRef<HTMLElement>('jumpListEl')
const jumpPanelEl = useTemplateRef<HTMLElement>('jumpPanelEl')
const jumpTriggerRef = useTemplateRef<InstanceType<typeof AppButton>>('jumpTriggerRef')
const uid = useId().replace(/[^a-zA-Z0-9_-]+/g, '')
const jumpListboxId = `chapter-jump-list-${uid}`
const jumpOptionId = (idx: number) => `chapter-jump-opt-${uid}-${idx}`

let pendingSegmentOverride: number | null = null

const activeOrdinalLabel = computed(
  () => props.chapters[props.activeIndex]?.index ?? props.chapters[0]?.index ?? 1,
)

const jumpSegments = computed(() => {
  const len = props.chapters.length
  const count = Math.ceil(len / JUMP_SEGMENT_SIZE)
  return Array.from({ length: count }, (_, segIdx) => {
    const startIdx = segIdx * JUMP_SEGMENT_SIZE
    const endIdx = Math.min(len, startIdx + JUMP_SEGMENT_SIZE)
    const firstOrdinal = props.chapters[startIdx]?.index ?? startIdx + 1
    const lastOrdinal = props.chapters[endIdx - 1]?.index ?? endIdx
    return {
      segIdx,
      startIdx,
      endIdx,
      label: `${firstOrdinal}–${lastOrdinal}`,
    }
  })
})

const trimmedJumpQuery = computed(() => jumpQuery.value.trim().toLowerCase())

const filteredJump = computed(() => {
  const list = props.chapters
  const q = trimmedJumpQuery.value
  if (!q) {
    const seg = jumpSegments.value[selectedSegment.value] ?? jumpSegments.value[0]
    if (!seg) {
      return {
        items: [] as Chapter[],
        total: 0,
        isSegmentTruncated: false,
        isSearchTruncated: false,
      }
    }
    const slice = list.slice(seg.startIdx, seg.endIdx)
    if (segmentExpanded.value || slice.length <= JUMP_RENDER_LIMIT) {
      return {
        items: slice,
        total: slice.length,
        isSegmentTruncated: false,
        isSearchTruncated: false,
      }
    }
    const localActive =
      props.activeIndex >= seg.startIdx && props.activeIndex < seg.endIdx
        ? props.activeIndex - seg.startIdx
        : 0
    const offset =
      localActive >= JUMP_RENDER_LIMIT
        ? Math.min(
            slice.length - JUMP_RENDER_LIMIT,
            Math.max(0, localActive - ACTIVE_TOP_CONTEXT_OFFSET),
          )
        : 0
    return {
      items: slice.slice(offset, offset + JUMP_RENDER_LIMIT),
      total: slice.length,
      isSegmentTruncated: true,
      isSearchTruncated: false,
    }
  }

  const ordered = filterChapterItems(list, q, (chapter) => chapter)
  const limit = searchExpanded.value ? ordered.length : JUMP_RENDER_LIMIT
  return {
    items: ordered.slice(0, limit),
    total: ordered.length,
    isSegmentTruncated: false,
    isSearchTruncated: ordered.length > JUMP_RENDER_LIMIT && !searchExpanded.value,
  }
})

const activeJumpOptionId = computed(() => {
  if (!jumpOpen.value) return undefined
  const items = filteredJump.value.items
  if (items.length === 0) return undefined
  const idx = Math.min(Math.max(activeJumpIndex.value, 0), items.length - 1)
  return jumpOptionId(idx)
})

watch(trimmedJumpQuery, () => {
  searchExpanded.value = false
  activeJumpIndex.value = 0
})

watch(
  () => filteredJump.value.items,
  (items) => {
    if (items.length === 0) {
      activeJumpIndex.value = 0
      return
    }
    if (activeJumpIndex.value >= items.length) {
      activeJumpIndex.value = items.length - 1
    }
  },
)

watch(activeJumpIndex, () => {
  void nextTick(() => {
    const el = jumpListEl.value?.querySelector<HTMLElement>('[data-jump-active="true"]')
    el?.scrollIntoView?.({ block: 'nearest' })
  })
})

function segmentIndexFor(chapIdx: number): number {
  const maxIdx = Math.max(0, props.chapters.length - 1)
  return Math.floor(clamp(chapIdx, 0, maxIdx) / JUMP_SEGMENT_SIZE)
}

function resetJumpPanel(segIdx: number) {
  pendingSegmentOverride = null
  selectedSegment.value = segIdx
  segmentExpanded.value = false
  searchExpanded.value = false
  activeJumpIndex.value = 0
  jumpQuery.value = ''
  void nextTick(() => jumpInputEl.value?.focus())
}

/**
 * 打开快速跳话浮层并定位到指定数组下标所属分段（缺省为当前激活章节所在分段）。
 *
 * @param targetIdx 目标章节在 `chapters` 中的数组下标。
 */
function openAt(targetIdx?: number) {
  const targetSeg = segmentIndexFor(targetIdx ?? Math.max(0, props.activeIndex))
  if (jumpOpen.value) {
    resetJumpPanel(targetSeg)
    return
  }
  pendingSegmentOverride = targetSeg
  jumpOpen.value = true
}

function onJumpOpen() {
  resetJumpPanel(pendingSegmentOverride ?? segmentIndexFor(Math.max(0, props.activeIndex)))
}

function focusTrigger() {
  void nextTick(() => {
    const raw = jumpTriggerRef.value
    const el = raw && typeof raw === 'object' && '$el' in raw ? (raw as { $el: unknown }).$el : raw
    if (el instanceof HTMLElement) {
      el.focus({ preventScroll: true })
    }
  })
}

function onJumpClose() {
  pendingSegmentOverride = null
  const active = typeof document !== 'undefined' ? document.activeElement : null
  const shouldRestore =
    !active ||
    active === document.body ||
    Boolean(jumpPanelEl.value && jumpPanelEl.value.contains(active))
  if (shouldRestore) {
    focusTrigger()
  }
}

function selectSegment(segIdx: number) {
  selectedSegment.value = segIdx
  segmentExpanded.value = false
  activeJumpIndex.value = 0
}

function selectJumpChapter(id: string) {
  jumpOpen.value = false
  if (id !== props.activeId) {
    emit('change', id)
  }
}

function onJumpInputKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  const items = filteredJump.value.items
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (items.length === 0) return
    event.preventDefault()
    const step = event.key === 'ArrowDown' ? 1 : -1
    activeJumpIndex.value = (activeJumpIndex.value + step + items.length) % items.length
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    submitJumpQuery()
  }
}

function submitJumpQuery() {
  const items = filteredJump.value.items
  const target = items[activeJumpIndex.value] ?? items[0]
  if (target) {
    selectJumpChapter(target.id)
  }
}

function expandJumpResults() {
  if (trimmedJumpQuery.value) {
    searchExpanded.value = true
  } else {
    segmentExpanded.value = true
  }
}

defineExpose({ openAt })
</script>

<template>
  <AppPopover
    v-model:open="jumpOpen"
    side="bottom"
    align="end"
    width="min(22rem, calc(100vw - 2rem))"
    aria-label="快速跳话"
    @open="onJumpOpen"
    @close="onJumpClose"
  >
    <template #default="{ open, commandProps }">
      <AppButton
        ref="jumpTriggerRef"
        variant="ghost"
        size="md"
        icon="search"
        class="chapter-jump-trigger flex-none gap-1.5 px-2.5 font-mono text-xs"
        v-bind="commandProps"
        :aria-expanded="open"
        aria-label="快速跳转到任意话"
        title="快速跳转到任意话"
      >
        {{ activeOrdinalLabel }}/{{ chapters.length }}
        <template #suffix>
          <AppIcon name="chevron-down" size="xs" />
        </template>
      </AppButton>
    </template>

    <template #content>
      <div ref="jumpPanelEl" class="grid gap-2.5 p-3">
        <input
          ref="jumpInputEl"
          v-model="jumpQuery"
          type="search"
          role="combobox"
          class="field-input chapter-jump-input min-h-control-sm text-xs"
          placeholder="输入话号（如 680）或标题，回车直达"
          aria-label="输入话号或标题关键词"
          aria-autocomplete="list"
          :aria-expanded="jumpOpen && filteredJump.items.length > 0"
          :aria-controls="jumpOpen && filteredJump.items.length > 0 ? jumpListboxId : undefined"
          :aria-activedescendant="activeJumpOptionId"
          @keydown="onJumpInputKeydown"
        />

        <div
          v-if="!trimmedJumpQuery && jumpSegments.length > 1"
          class="scrollbar-thin flex gap-1.5 overflow-x-auto pb-1"
          role="group"
          aria-label="百话分段"
        >
          <button
            v-for="seg in jumpSegments"
            :key="seg.segIdx"
            type="button"
            class="chapter-segment-btn flex-none py-1 px-2 border border-line rounded-1 bg-paper-1 text-ink-1 font-mono text-caption whitespace-nowrap"
            :aria-pressed="selectedSegment === seg.segIdx"
            :data-selected="selectedSegment === seg.segIdx"
            @click="selectSegment(seg.segIdx)"
          >
            {{ seg.label }}
          </button>
        </div>

        <div
          v-if="filteredJump.items.length > 0"
          :id="jumpListboxId"
          ref="jumpListEl"
          class="scrollbar-thin grid gap-1 max-h-64 overflow-y-auto"
          role="listbox"
          aria-label="章节列表"
        >
          <button
            v-for="(chap, idx) in filteredJump.items"
            :id="jumpOptionId(idx)"
            :key="chap.id"
            type="button"
            role="option"
            tabindex="-1"
            class="chapter-jump-item flex items-center gap-2 w-full min-h-control-sm py-1.5 px-2.5 border border-transparent rounded-1 bg-transparent text-ink-0 text-xs text-left hover:bg-paper-1 hover:border-line"
            :aria-selected="chap.id === activeId"
            :data-active="chap.id === activeId"
            :data-jump-active="idx === activeJumpIndex"
            @click="selectJumpChapter(chap.id)"
          >
            <span class="chapter-jump-idx flex-none min-w-9 font-mono text-ink-2">{{
              chap.index
            }}</span>
            <span class="flex-auto min-w-0 truncate">{{
              chap.title || `第 ${chap.index} 話`
            }}</span>
            <span class="flex-none font-mono text-caption text-ink-2">{{ chap.page_count }} P</span>
          </button>
        </div>
        <p v-else class="chapter-jump-empty m-0 py-4 px-2 text-center text-xs text-ink-2">
          未找到匹配章节
        </p>

        <div
          v-if="filteredJump.isSegmentTruncated || filteredJump.isSearchTruncated"
          class="flex-between gap-2 pt-2 border-t border-line"
        >
          <span
            v-if="filteredJump.isSegmentTruncated"
            class="chapter-jump-note text-caption text-ink-2"
          >
            本段共 {{ filteredJump.total }} 话（展示 {{ filteredJump.items.length }} 话）
          </span>
          <span v-else class="chapter-jump-note text-caption text-ink-2">
            匹配 {{ filteredJump.total }} 话，仅显示前 {{ JUMP_RENDER_LIMIT }} 条
          </span>
          <AppButton
            variant="text"
            size="xs"
            class="chapter-jump-expand shrink-0 text-accent-strong font-semibold hover-only:hover:bg-accent-soft"
            @click="expandJumpResults"
          >
            {{ trimmedJumpQuery ? '显示全部匹配' : '显示本段全部' }}
          </AppButton>
        </div>
      </div>
    </template>
  </AppPopover>
</template>

<style scoped>
.chapter-jump-trigger[aria-expanded='true'],
.chapter-segment-btn[data-selected='true'],
.chapter-jump-item[data-active='true'],
.chapter-jump-item[data-jump-active='true'] {
  border-color: var(--accent);
  background-color: var(--accent-soft);
  color: var(--accent-strong);
}

.chapter-segment-btn[data-selected='true'],
.chapter-jump-item[data-active='true'],
.chapter-jump-item[data-jump-active='true'] {
  font-weight: 600;
}

.chapter-jump-item[data-active='true'] .chapter-jump-idx,
.chapter-jump-item[data-jump-active='true'] .chapter-jump-idx {
  color: var(--accent-strong);
}

.chapter-jump-expand:active:not(:disabled) {
  background-color: --mix(var(--accent), 24%);
}
</style>
