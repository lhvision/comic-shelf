<script setup lang="ts">
/**
 * ReaderPipSwitcherPanel.vue — 桌面悬浮阅览窗「选话目录 / 快捷换书」抽屉面板。
 * 支持多章节直选跳话，以及按标题 / 车号 / 作者检索并按在读优先排序的快捷换书。
 */
import { computed, ref, useTemplateRef, watch } from 'vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import ReaderPipBookItem from '@/components/reader/pip/ReaderPipBookItem.vue'
import type { Chapter, LibrarySummary } from '@/types'
import { isCompletedComic, isInProgressComic } from '@/utils/is'
import { getImportedTimestamp } from '@/utils/libraryFilterCore'

const MAX_SWITCHER_ITEMS = 30

function getStatusRank(item: LibrarySummary): number {
  if (isInProgressComic(item)) return 0
  if (!isCompletedComic(item)) return 1
  return 2
}

const props = defineProps<{
  mode: 'chapters' | 'books'
  chapters: Chapter[]
  currentChapterId: string | null
  currentSource: string
  currentSourceId: string
  libraryItems: LibrarySummary[]
  hasChapters: boolean
  canSwitchBooks: boolean
}>()

defineEmits<{
  switchMode: [mode: 'chapters' | 'books']
  close: []
  selectChapter: [chapterId: string]
  selectComic: [source: string, sourceId: string]
}>()

const searchQuery = ref('')
const searchInputEl = useTemplateRef<HTMLInputElement>('searchInputEl')

const quickSwitchBooks = computed<LibrarySummary[]>(() => {
  if (!props.canSwitchBooks || props.mode !== 'books') return []
  const query = searchQuery.value.trim().toLowerCase()
  const filtered = props.libraryItems.filter((item) => {
    if (!item) return false
    if (item.source === props.currentSource && item.source_id === props.currentSourceId) {
      return false
    }
    if (!query) return true
    const haystack = [item.title, item.display_id, ...(item.authors ?? [])].join('\n').toLowerCase()
    return haystack.includes(query)
  })

  return filtered
    .toSorted((a, b) => {
      const rankDiff = getStatusRank(a) - getStatusRank(b)
      if (rankDiff !== 0) return rankDiff
      return getImportedTimestamp(b) - getImportedTimestamp(a)
    })
    .slice(0, MAX_SWITCHER_ITEMS)
})

watch(
  () => props.mode,
  (mode) => {
    if (mode === 'books') {
      searchInputEl.value?.focus()
    }
  },
  { flush: 'post', immediate: true },
)

watch(
  () => `${props.currentSource}/${props.currentSourceId}`,
  () => {
    searchQuery.value = ''
  },
)
</script>

<template>
  <section
    class="pip-switcher-panel w-full h-full min-w-0 min-h-0 grid grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-2 p-2 box-border"
    :aria-label="mode === 'chapters' ? '本话章节目录' : '快捷切换藏书'"
  >
    <div class="min-w-0 flex-between gap-2">
      <div class="pip-switcher-tab-group flex gap-1" role="tablist" aria-label="切换目录与藏书">
        <button
          v-if="hasChapters"
          type="button"
          role="tab"
          class="pip-tab-btn py-1 px-2.5 rounded-pill border text-xs cursor-pointer"
          :class="
            mode === 'chapters'
              ? 'is-active bg-reader-surface-strong text-reader-ink border-reader-accent'
              : 'bg-transparent text-reader-muted border-reader-line'
          "
          :aria-selected="mode === 'chapters'"
          @click="$emit('switchMode', 'chapters')"
        >
          本话目录 ({{ chapters.length }})
        </button>
        <button
          v-if="canSwitchBooks"
          type="button"
          role="tab"
          class="pip-tab-btn py-1 px-2.5 rounded-pill border text-xs cursor-pointer"
          :class="
            mode === 'books'
              ? 'is-active bg-reader-surface-strong text-reader-ink border-reader-accent'
              : 'bg-transparent text-reader-muted border-reader-line'
          "
          :aria-selected="mode === 'books'"
          @click="$emit('switchMode', 'books')"
        >
          快捷换书
        </button>
      </div>
      <AppButton
        theme="reader"
        variant="ghost"
        size="xs"
        shape="circle"
        icon="close"
        aria-label="关闭切换面板"
        @click="$emit('close')"
      />
    </div>

    <div
      v-if="mode === 'chapters'"
      class="scrollbar-thin min-w-0 min-h-0 overflow-x-hidden overflow-y-auto grid grid-cols-1 content-start gap-1.5"
    >
      <button
        v-for="ch in chapters"
        :key="ch.id"
        type="button"
        class="pip-chapter-item w-full min-w-0 flex-between gap-2.5 p-2 rounded-2 border bg-reader-surface text-reader-ink text-left cursor-pointer hover:bg-reader-surface-hover"
        :class="
          ch.id === currentChapterId ? 'is-current border-reader-accent' : 'border-reader-line-soft'
        "
        @click="$emit('selectChapter', ch.id)"
      >
        <span class="min-w-0 text-xs truncate">第 {{ ch.index }} 話 · {{ ch.title }}</span>
        <span class="shrink-0 font-mono text-caption text-reader-muted">
          {{ ch.id === currentChapterId ? '在看 · ' : '' }}{{ ch.page_count }}P
        </span>
      </button>
    </div>

    <div v-else class="min-w-0 min-h-0 grid grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-2">
      <label
        class="min-w-0 flex items-center gap-2 py-1.5 px-2.5 rounded-2 bg-reader-surface border border-reader-line text-reader-muted"
      >
        <AppIcon name="search" size="xs" />
        <input
          ref="searchInputEl"
          v-model="searchQuery"
          type="search"
          class="w-full min-w-0 border-0 outline-none bg-transparent text-reader-ink text-xs"
          placeholder="搜标题 / 车号 / 作者…"
          aria-label="搜索书库藏书"
        />
      </label>

      <div
        class="scrollbar-thin min-w-0 min-h-0 overflow-x-hidden overflow-y-auto grid grid-cols-1 content-start gap-1.5"
      >
        <ReaderPipBookItem
          v-for="item in quickSwitchBooks"
          :key="`${item.source}/${item.source_id}`"
          :item="item"
          @select="(src, sid) => $emit('selectComic', src, sid)"
        />
        <p
          v-if="quickSwitchBooks.length === 0"
          class="my-4 font-mono text-caption text-reader-muted text-center truncate"
        >
          未找到匹配的藏书
        </p>
      </div>
    </div>
  </section>
</template>
