<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useLibraryStore } from '@/stores/library'
import AppButton from '@/components/AppButton.vue'
import AppChip from '@/components/AppChip.vue'
import AppIcon from '@/components/AppIcon.vue'

const currentTags = defineModel<string[]>({ default: () => [] })

const props = withDefaults(
  defineProps<{
    maxSuggestions?: number
    source?: string
  }>(),
  {
    maxSuggestions: 15,
  },
)

const store = useLibraryStore()
const newTagInput = ref('')

onMounted(() => {
  if (!store.facets) {
    void store.loadFacets(props.source)
  }
})

const popularTags = computed(() => {
  const selected = currentTags.value ?? []
  // 优先直接使用后端聚合好的全馆最热门标签池（突破分页限制，覆盖全馆万本真实数据）
  if (store.facets?.top_tags && store.facets.top_tags.length > 0) {
    return store.facets.top_tags
      .map(([t]) => t)
      .filter((t) => !selected.includes(t))
      .slice(0, props.maxSuggestions)
  }
  // 降级兜底：从当前 store.items 提取
  const counts: Record<string, number> = {}
  for (const item of store.items) {
    for (const t of item.tags || []) {
      counts[t] = (counts[t] || 0) + 1
    }
  }
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([t]) => t)
    .filter((t) => !selected.includes(t))
    .slice(0, props.maxSuggestions)
})

function removeTag(index: number) {
  const next = [...(currentTags.value ?? [])]
  next.splice(index, 1)
  currentTags.value = next
}

function addTag(tagText: string) {
  const trimmed = tagText.trim().replace(/^#/, '')
  const current = currentTags.value ?? []
  if (trimmed && !current.includes(trimmed)) {
    currentTags.value = [...current, trimmed]
  }
  newTagInput.value = ''
}

function onTagKeyDown(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Enter' || e.key === ',' || e.key === '，' || e.key === ' ') {
    e.preventDefault()
    addTag(newTagInput.value)
  }
}
</script>

<template>
  <div class="tag-manager grid gap-2.5 p-3 border border-line rounded-2">
    <div class="flex flex-wrap items-center gap-2 min-h-8">
      <AppChip
        v-for="(tag, idx) in currentTags"
        :key="tag"
        removable
        :remove-aria-label="`删除标签 ${tag}`"
        @remove="removeTag(idx)"
      >
        {{ tag }}
      </AppChip>
      <span v-if="currentTags.length === 0" class="text-xs text-ink-2">暂无标签</span>
    </div>

    <div class="flex gap-2">
      <input
        v-model="newTagInput"
        class="field-input tag-input-box flex-1"
        type="text"
        placeholder="+ 输入新标签，按 Enter 或空格添加…"
        @keydown="onTagKeyDown"
      />
      <AppButton
        variant="ghost"
        size="sm"
        type="button"
        :disabled="!newTagInput.trim()"
        @click="addTag(newTagInput)"
      >
        添加
      </AppButton>
    </div>

    <div
      v-if="popularTags.length > 0"
      class="flex flex-col gap-2 pt-2.5 mt-1 border-t border-dashed border-line"
    >
      <span class="inline-flex items-center gap-1 text-xs font-medium text-ink-2">
        <AppIcon name="search" size="xs" />
        <span>热门快选：</span>
      </span>
      <div class="popular-chips flex flex-wrap gap-2">
        <AppChip v-for="popTag in popularTags" :key="popTag" @click="addTag(popTag)">
          + {{ popTag }}
        </AppChip>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* --mix 纸面轻底色留在 scoped */
.tag-manager {
  background: --mix(var(--paper-1), 40%);
}
</style>
