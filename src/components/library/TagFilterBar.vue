<script setup lang="ts">
/**
 * TagFilterBar.vue — 书架多维状态与分类标签筛选工具栏
 *
 * @description
 * 提供藏书多维筛选能力：
 * 1. 「只看喜欢」微件开关（独立正交维度）
 * 2. 「全部 / 在读 / 已读」分段选择器（SegmentedTabs，互斥单选，同步 URL ?status=）
 * 3. 分类标签 Chips 与高频/溢出收纳浮层（前 8 个默认外露，其余收纳至基于 HTML Popover API 的顶层气泡浮层）
 *
 * 架构重构（ADR 0014 演进、Trace-20260910 性能落地与 Impeccable A 轨评审）：
 * - 彻底废弃在文档流中推挤书架卡片的 grid-template-rows 尺寸插值；
 * - 溢出标签全面收敛至基于 HTML Popover API + CSS Anchor Positioning 的 AppPopover 顶层浮层；
 * - 页面高度保持严格静止，0 页面推挤，0 几何重排，彻底消除 144Hz 屏幕与集成显卡下的连续掉帧；
 * - 补齐无障碍焦点归还（Focus Restoration，WCAG 2.1 2.4.3）与溢出标签双向清除闭环（Header Clear / Pinned Active Tag / Close Restoration）。
 *
 * @prop {boolean} favoritesOnly - 是否仅筛选已加入喜欢的藏书
 * @prop {Array<[string, number]>} tagCounts - 全库或当前来源前 18/30 高频标签及其计数
 * @prop {number} filteredCount - 当前筛选命中的条目数
 *
 * @model {boolean} [trayExpanded=false] - 标签更多抽屉/气泡展开状态
 * @model {string[]} [activeTags=[]] - 当前选中的多标签集合（交集筛选，上限 5 个）
 * @model {ReadingStatus} [readingStatus='all'] - 当前选中的阅读状态（'all' | 'reading' | 'completed'）
 *
 * @emit toggleFavorites - 切换只看喜欢状态
 * @emit clearAll - 清除全部活动筛选维度（标签、喜欢状态及阅读状态）
 * @emit copyLink - 触发复制当前筛选直达深层链接
 */
import { computed, nextTick, useTemplateRef } from 'vue'
import { MAX_LIBRARY_FILTER_TAGS } from '@/utils/libraryFilterCore'
import { useToast } from '@/composables/useToast'
import AppIcon from '@/components/AppIcon.vue'
import AppChip from '@/components/AppChip.vue'
import AppPopover from '@/components/AppPopover.vue'
import SegmentedTabs, { type TabItem } from '@/components/SegmentedTabs.vue'
import type { ReadingStatus } from '@/types'

/** 抽屉/气泡展开状态双向绑定 */
const trayExpanded = defineModel<boolean>('trayExpanded', { default: false })
/** 当前选中的标签集合双向绑定 */
const activeTags = defineModel<string[]>('activeTags', { default: () => [] })
/** 当前选中的阅读状态双向绑定 */
const readingStatus = defineModel<ReadingStatus>('readingStatus', { default: 'all' })

export interface TagFilterBarProps {
  favoritesOnly: boolean
  /** [标签, 数量] 有序列表，按出现次数降序 */
  tagCounts: Array<[string, number]>
  /** 当前筛选命中的数量（用于提示文案） */
  filteredCount: number
}

const props = defineProps<TagFilterBarProps>()

const emit = defineEmits<{
  toggleFavorites: []
  clearAll: []
  copyLink: []
}>()

const readingStatusTabs: TabItem<ReadingStatus>[] = [
  { key: 'all', label: '全部' },
  { key: 'reading', label: '在读' },
  { key: 'completed', label: '已读' },
]

const { toast } = useToast()

/** 默认展示的高频标签数（连「全部标签」一起 ≤9 个 chip） */
const VISIBLE_TAGS = 8

const moreCount = computed(() => Math.max(0, props.tagCounts.length - VISIBLE_TAGS))
const primaryTags = computed(() => props.tagCounts.slice(0, VISIBLE_TAGS))
const overflowTags = computed(() => props.tagCounts.slice(VISIBLE_TAGS))
const overflowTagNames = computed(() => new Set(overflowTags.value.map(([t]) => t)))

/** 当前激活标签中属于次级溢出标签的集合 */
const activeOverflowTags = computed(() =>
  activeTags.value.filter((t) => overflowTagNames.value.has(t)),
)

/** 是否有次级溢出标签被激活 */
const isOverflowActive = computed(() => activeOverflowTags.value.length > 0)

function getTagCount(tag: string): number | undefined {
  const match = props.tagCounts.find(([t]) => t === tag)
  return match ? match[1] : undefined
}

/** 「更多标签」按钮文案动态计算 */
const moreButtonLabel = computed(() => {
  if (trayExpanded.value) return '收起标签'
  if (activeOverflowTags.value.length === 1) {
    return `标签：${activeOverflowTags.value[0]}`
  }
  if (activeOverflowTags.value.length > 1) {
    return `更多 · ${moreCount.value} (已选 ${activeOverflowTags.value.length})`
  }
  return `更多 · ${moreCount.value}`
})

/** 触发器元素引用（用于浮层关闭后的焦点归还） */
const triggerChipRef = useTemplateRef<InstanceType<typeof AppChip>>('triggerChipRef')

function focusTrigger() {
  nextTick(() => {
    const raw = triggerChipRef.value
    const el = raw && typeof raw === 'object' && '$el' in raw ? (raw as { $el: unknown }).$el : raw
    if (el instanceof HTMLElement) {
      el.focus()
    }
  })
}

function isTagActive(tag: string): boolean {
  return activeTags.value.includes(tag)
}

function selectTag(tag: string) {
  if (isTagActive(tag)) {
    activeTags.value = activeTags.value.filter((t) => t !== tag)
  } else {
    if (activeTags.value.length >= MAX_LIBRARY_FILTER_TAGS) {
      toast(`最多支持同时筛选 ${MAX_LIBRARY_FILTER_TAGS} 个标签`, 'info')
      return
    }
    activeTags.value = [...activeTags.value, tag]
  }
}

function removeTag(tag: string) {
  activeTags.value = activeTags.value.filter((t) => t !== tag)
}

function clearFilter() {
  activeTags.value = []
}

/** 是否处于激活筛选态（标签、喜欢或状态非初态） */
const hasActiveFilters = computed(
  () => activeTags.value.length > 0 || props.favoritesOnly || readingStatus.value !== 'all',
)

/** 底部筛选摘要提示文案 */
const filterSummaryText = computed(() => {
  const parts: string[] = []
  if (activeTags.value.length > 0) {
    parts.push(`标签「${activeTags.value.join(' · ')}」`)
  }
  if (props.favoritesOnly) {
    parts.push('只看喜欢')
  }
  if (readingStatus.value === 'reading') {
    parts.push('在读')
  } else if (readingStatus.value === 'completed') {
    parts.push('已读')
  }
  return parts.length > 0 ? parts.join(' · ') : ''
})

/** 筛选结果状态播报文案（同步供可视摘要与常驻无障碍 live region 使用） */
const filterStatusAnnouncement = computed(() =>
  hasActiveFilters.value ? `正在查看${filterSummaryText.value}的 ${props.filteredCount} 本` : '',
)

function clearAllFilters() {
  activeTags.value = []
  readingStatus.value = 'all'
  emit('clearAll')
}
</script>

<template>
  <div class="filter-toolbar">
    <div class="filter-cluster cluster" role="group" aria-label="书库筛选与标签">
      <AppChip class="favorite-filter" :pressed="favoritesOnly" @click="emit('toggleFavorites')">
        <template #prefix>
          <AppIcon class="heart-icon" :name="favoritesOnly ? 'heart-filled' : 'heart'" size="xs" />
        </template>
        <span>只看喜欢</span>
      </AppChip>

      <span class="filter-divider" aria-hidden="true" />

      <SegmentedTabs
        class="reading-status-tabs"
        v-model="readingStatus"
        :items="readingStatusTabs"
        size="sm"
        aria-label="阅读状态筛选"
      />

      <span v-if="tagCounts.length" class="filter-divider" aria-hidden="true" />

      <template v-if="tagCounts.length">
        <AppChip :pressed="activeTags.length === 0" @click="clearFilter"> 全部标签 </AppChip>
        <AppChip
          v-for="[tag, count] in primaryTags"
          :key="tag"
          :pressed="isTagActive(tag)"
          :count="count"
          @click="selectTag(tag)"
        >
          {{ tag }}
        </AppChip>

        <!-- 溢出次级标签：基于 HTML Popover API + CSS Anchor Positioning 的顶层气泡浮层 -->
        <AppPopover
          v-if="moreCount > 0"
          v-model:open="trayExpanded"
          side="bottom"
          align="start"
          arrow
          width="min(30rem, calc(100vw - 2rem))"
          aria-label="更多分类标签"
          role="dialog"
          @close="focusTrigger"
        >
          <template #default="{ open, targetId }">
            <AppChip
              ref="triggerChipRef"
              class="more-tags"
              :class="{ 'is-active-filter': isOverflowActive }"
              :pressed="isOverflowActive"
              :aria-expanded="open"
              :aria-controls="targetId"
              :commandfor="targetId"
              command="toggle-popover"
            >
              <span>{{ moreButtonLabel }}</span>
              <template #suffix>
                <AppIcon
                  name="chevron-down"
                  size="xs"
                  class="more-chevron"
                  :class="{ 'is-rotated': open }"
                />
              </template>
            </AppChip>
          </template>

          <template #content>
            <div class="overflow-popover-panel">
              <div class="overflow-popover-header">
                <div class="overflow-title-group">
                  <span class="overflow-title">更多分类标签</span>
                  <span class="overflow-meta">{{ moreCount }} 个次级标签</span>
                </div>
                <button
                  v-if="isOverflowActive"
                  type="button"
                  class="overflow-clear-btn touch-target--y"
                  @click="clearFilter"
                >
                  清除筛选
                </button>
              </div>

              <!-- 置顶当前已激活的次级标签集合 -->
              <div v-if="isOverflowActive" class="overflow-active-row">
                <span class="overflow-active-label">当前在看：</span>
                <div class="cluster overflow-active-chips">
                  <AppChip
                    v-for="tag in activeOverflowTags"
                    :key="tag"
                    pressed
                    removable
                    remove-aria-label="清除该次级标签筛选"
                    :count="getTagCount(tag)"
                    @remove="removeTag(tag)"
                  >
                    {{ tag }}
                  </AppChip>
                </div>
              </div>

              <div class="overflow-cluster cluster">
                <AppChip
                  v-for="[tag, count] in overflowTags"
                  :key="tag"
                  :pressed="isTagActive(tag)"
                  :count="count"
                  @click="selectTag(tag)"
                >
                  {{ tag }}
                </AppChip>
              </div>
            </div>
          </template>
        </AppPopover>
      </template>
    </div>

    <p v-if="hasActiveFilters" class="filter-note">
      <span>{{ filterStatusAnnouncement }}</span>
      <button
        class="copy-link-btn touch-target--y"
        type="button"
        title="复制当前筛选直达链接"
        aria-label="复制当前筛选直达链接"
        @click="emit('copyLink')"
      >
        <AppIcon name="copy" size="xs" />
        <span>复制筛选链接</span>
      </button>
      <button class="clear-btn touch-target--y" type="button" @click="clearAllFilters">
        清除筛选
      </button>
    </p>
    <span class="visually-hidden" role="status" aria-live="polite">
      {{ filterStatusAnnouncement }}
    </span>
  </div>
</template>

<style scoped>
.filter-toolbar {
  padding: var(--space-4) 0 var(--space-2);
}

.filter-cluster {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.favorite-filter {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}

.reading-status-tabs {
  margin-inline: 0;
}

.favorite-filter .heart-icon {
  width: 0.85rem;
  height: 0.85rem;
  fill: transparent;
  stroke: currentColor;
  stroke-width: 2;
  transition: fill var(--duration-1) var(--ease-out);
}

.favorite-filter[aria-pressed='true'] .heart-icon {
  fill: currentColor;
}

.filter-divider {
  width: 1px;
  height: 1.25rem;
  background: var(--line-strong);
  margin-inline: var(--space-1);
}

.more-tags {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  font-variant-numeric: tabular-nums;
}

.more-tags.is-active-filter {
  font-weight: 600;
}

.more-chevron {
  transition: if(
    media(prefers-reduced-motion: reduce): none; else: transform var(--duration-2)
      var(--ease-spring)
  );
}

.more-chevron.is-rotated {
  transform: rotate(180deg);
}

/* 溢出标签顶层浮层内容区 */
.overflow-popover-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4) var(--space-4);
}

.overflow-popover-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--line);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  color: var(--ink-2);
}

.overflow-title-group {
  display: inline-flex;
  align-items: baseline;
  gap: var(--space-2);
}

.overflow-title {
  font-weight: 600;
  color: var(--ink-1);
}

.overflow-meta {
  font-size: var(--text-caption);
  color: var(--ink-2);
}

.overflow-clear-btn {
  position: relative;
  background: transparent;
  border: none;
  color: var(--accent-strong);
  font-size: var(--text-caption);
  cursor: pointer;
  padding: 0;
  text-decoration: underline;
  text-underline-offset: 2px;
}

@media (hover: hover) {
  .overflow-clear-btn:hover {
    color: var(--accent);
  }
}

.overflow-active-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1-5) var(--space-2);
  background: --mix(var(--paper-1), 70%);
  border-radius: var(--radius-1);
}

.overflow-active-label {
  font-size: var(--text-caption);
  color: var(--ink-2);
}

.overflow-cluster {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  flex-wrap: balance;
  gap: var(--space-2);
  max-height: min(50dvh, 22rem);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding-right: var(--space-1);
  padding-block: var(--space-0-5);
}

.filter-note {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-3);
  margin-top: var(--space-3);
  padding: var(--space-1-5) var(--space-3);
  border-radius: var(--radius-1);
  background: --mix(var(--paper-1), 60%);
  color: var(--ink-1);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}

.copy-link-btn,
.clear-btn {
  position: relative;
  background: transparent;
  border: none;
  color: var(--accent-strong);
  cursor: pointer;
  padding: 0;
  font: inherit;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  transition: opacity var(--duration-1) var(--ease-out);
}

@media (hover: hover) {
  .copy-link-btn:hover,
  .clear-btn:hover {
    opacity: 0.8;
  }
}

.clear-btn {
  text-decoration: underline;
  text-underline-offset: 3px;
}

@media (pointer: coarse) {
  .filter-cluster,
  .overflow-cluster {
    row-gap: var(--space-4);
  }

  .filter-note {
    row-gap: var(--space-4);
    margin-top: var(--space-4);
  }
}

@media (max-width: 680px) {
  .filter-divider {
    display: none;
  }
}
</style>
