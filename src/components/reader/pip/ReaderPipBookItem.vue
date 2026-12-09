<script setup lang="ts">
/**
 * ReaderPipBookItem.vue — 桌面悬浮阅览窗通用书目条目卡片。
 * 复用于顶栏「快捷换书」抽屉与末页「全卷完 · 接卷推荐」列表。
 */
import { coverSrcset } from '@/api/client'
import type { LibrarySummary } from '@/types'
import { isCompletedComic, isInProgressComic } from '@/utils/is'

const props = withDefaults(
  defineProps<{
    item: LibrarySummary
    showAuthor?: boolean
  }>(),
  {
    showAuthor: false,
  },
)

defineEmits<{
  select: [source: string, sourceId: string]
}>()

function formatBookStatus(item: LibrarySummary): string {
  if (isCompletedComic(item)) return '已读完'
  if (isInProgressComic(item)) return `在读 ${item.last_page}/${item.page_count}P`
  return '未读'
}

function formatBookMeta(item: LibrarySummary, showAuthor: boolean): string {
  const status = formatBookStatus(item)
  return showAuthor
    ? `${status} · ${item.authors.join(' / ') || '佚名'}`
    : `${item.display_id} · ${status}`
}

function bookCoverSrcset(cover?: string): string | undefined {
  if (!cover) return undefined
  return coverSrcset(cover) || undefined
}
</script>

<template>
  <button
    type="button"
    class="pip-book-item w-full min-w-0 flex items-center justify-start gap-2.5 p-2 rounded-2 border border-reader-line-soft bg-reader-surface text-reader-ink text-left cursor-pointer hover:bg-reader-surface-hover"
    @click="$emit('select', props.item.source, props.item.source_id)"
  >
    <img
      v-if="props.item.cover_paths?.[0]"
      :src="props.item.cover_paths[0]"
      :srcset="bookCoverSrcset(props.item.cover_paths[0])"
      sizes="120px"
      :alt="props.item.title"
      class="w-9 h-12 object-cover rounded-1 shrink-0 bg-reader-bg"
      loading="lazy"
      decoding="async"
    />
    <div
      v-else
      class="w-9 h-12 rounded-1 shrink-0 bg-reader-bg grid place-items-center font-mono text-caption text-reader-muted"
    >
      {{ props.item.display_id }}
    </div>
    <div class="min-w-0 grid grid-cols-1 gap-0.5">
      <strong class="pip-book-title text-xs font-semibold truncate">{{ props.item.title }}</strong>
      <span class="font-mono text-caption text-reader-muted truncate">
        {{ formatBookMeta(props.item, props.showAuthor) }}
      </span>
    </div>
  </button>
</template>
