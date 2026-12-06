<script setup lang="ts">
import { nextTick, useTemplateRef } from 'vue'
import { prefersReducedMotion } from '@/utils/is'
import PageTile from '@/components/detail/PageTile.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import AppChip from '@/components/AppChip.vue'
import type { PageRecord } from '@/types'

/**
 * 详情页「页面索引」整段 —— 标题 + 缩略图网格 + 尾格余量徽印 + 步进/全量折叠架。
 *
 * 彻底废除基于长距离 useIntersectionObserver 的贪婪无限滚动（根治长滚动条失控痛点）。
 * 结合 XboxYan 尾格印章哲学，当存在未展开画页时：
 * 1. 列表末尾独立追加「余页收纳」折叠卡（.page-tile-overflow），杜绝遮罩覆盖导致的幽灵焦点，点击就地展开下一批；
 * 2. 底部控制槽位提供「展开全部」与「收起画卷」，主动掌控权交还读者。
 */
const props = withDefaults(
  defineProps<{
    source: string
    sourceId: string
    /** 当前已渲染的页面（前面若干页） */
    pages: PageRecord[]
    /** 还剩多少页没有展开 */
    remainingPages: number
    /** 每次增量加载的步长 */
    pageStep: number
    /** 计数文案，如「已显示 24 / 120 页」 */
    showingRange: string
    /** 当前章节文案（如「第 2 話 · 标题」）；单章节作品为空字符串。 */
    chapterLabel?: string
    /** 章节起始全局页码（1-based）：传了则 tile 显示本章本地页码 */
    chapterStart?: number
    /** 来源章节 id：阅读器返回时回到该章节子路由 */
    chapterId?: string
    /** 是否处于已展开状态（支持收起） */
    canCollapse?: boolean
    /** 缓存穿透版本标识（重装页或分组调整后附带至缩略图 URL） */
    cacheVersion?: string
    /** 从占位骨架无缝切入时跳过首屏 @starting-style 入场弹跳 */
    skipEntryAnimation?: boolean
  }>(),
  {
    chapterLabel: '',
    chapterStart: undefined,
    chapterId: '',
    canCollapse: false,
    cacheVersion: undefined,
    skipEntryAnimation: false,
  },
)

const emit = defineEmits<{
  loadMore: []
  loadAll: []
  collapse: []
  pageCached: [index: number]
}>()

const sectionEl = useTemplateRef<HTMLElement>('sectionEl')

function localLabel(page: PageRecord) {
  return props.chapterStart ? page.index - props.chapterStart + 1 : page.index
}

function handleCollapse() {
  emit('collapse')
  void nextTick(() => {
    if (sectionEl.value && typeof sectionEl.value.scrollIntoView === 'function') {
      sectionEl.value.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'start',
      })
    }
  })
}
</script>

<template>
  <section ref="sectionEl" class="page-section" aria-labelledby="pages-title">
    <div class="page-section-head">
      <div>
        <h2 id="pages-title">页面索引</h2>
      </div>
      <p>点击任意页面直接进入阅读</p>
    </div>

    <div class="page-meta-row">
      <span class="page-count-note">
        {{ chapterLabel ? `${chapterLabel} · ` : '' }}{{ showingRange }}
      </span>
      <AppChip v-if="remainingPages > 0" size="sm" tone="accent" class="page-remaining-chip">
        余 {{ remainingPages }} 页已收纳
      </AppChip>
    </div>

    <div class="page-grid" :data-skip-entry="skipEntryAnimation ? 'true' : undefined">
      <PageTile
        v-for="page in pages"
        :key="page.index"
        :source="source"
        :source-id="sourceId"
        :index="page.index"
        :cached="page.cached"
        :label="localLabel(page)"
        :chapter-id="chapterId"
        :cache-version="cacheVersion"
        @cached="(idx) => emit('pageCached', idx)"
      />

      <!-- 画卷余页尾格折叠卡：仅保留核心单步展开按钮，保持网格列宽与高度齐整 -->
      <div
        v-if="remainingPages > 0"
        key="page-fold-card"
        class="page-fold-card page-tile-overflow fold-card is-compact surface"
        role="region"
        aria-label="画卷余页折叠收纳卡"
      >
        <div class="fold-card-body">
          <div class="fold-badge-wrap">
            <AppIcon name="book-open" size="xs" class="fold-badge-icon" />
            <span class="fold-badge-stamp">+{{ remainingPages }} 页已收纳</span>
          </div>
          <h4 class="fold-card-title">画卷余页已收纳</h4>
          <div class="fold-card-actions">
            <AppButton
              variant="primary"
              size="xs"
              icon="chevron-down"
              type="button"
              @click.prevent="emit('loadMore')"
            >
              再展开 {{ Math.min(pageStep, remainingPages) }} 页
            </AppButton>
          </div>
        </div>
      </div>
    </div>

    <!-- 画卷底部控制条：统一承载「展开全部」与「收起画卷」，避免在窄缩略图格内挤压多按钮 -->
    <div
      v-if="canCollapse || remainingPages > 0"
      class="page-sentinel page-fold-bar shelf-sentinel surface"
    >
      <div class="sentinel-info">
        <AppIcon name="book-open" size="sm" class="sentinel-icon" />
        <span class="sentinel-note">
          {{
            remainingPages > 0
              ? `已展现 ${pages.length} / ${pages.length + remainingPages} 页（余 ${remainingPages} 页已折叠）`
              : `已呈现 ${pages.length} / ${pages.length} 页画卷（全卷画页已展开）`
          }}
        </span>
      </div>

      <div class="sentinel-actions">
        <AppButton
          v-if="remainingPages > 0"
          variant="ghost"
          size="sm"
          icon="book-open"
          type="button"
          @click.prevent="emit('loadAll')"
        >
          展开全部
        </AppButton>
        <AppButton
          v-if="canCollapse"
          variant="ghost"
          size="sm"
          icon="chevron-up"
          type="button"
          @click.prevent="handleCollapse"
        >
          收起画卷
        </AppButton>
      </div>
    </div>
  </section>
</template>

<style scoped>
.page-section {
  margin-top: var(--space-8);
}

.page-section-head {
  display: flex;
  justify-content: space-between;
  align-items: end;
  gap: var(--space-4);
  padding-bottom: var(--space-4);
  border-bottom: 1px solid var(--line);
}

.page-section-head h2 {
  font-size: var(--text-2xl);
}

.page-section-head p {
  color: var(--ink-2);
  font-size: var(--text-sm);
}

.page-meta-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-3);
  margin-top: var(--space-3);
}

.page-count-note {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--ink-2);
}

.page-remaining-chip {
  font-family: var(--font-mono);
}

.page-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(7.5rem, 30vw), 1fr));
  gap: var(--space-4);
  margin-top: var(--space-5);
}

.page-fold-card .fold-card-actions .btn {
  width: 100%;
  min-height: if(media(width <= 680px): var(--control-md); else: 1.65rem);
  padding: var(--space-badge-y) var(--space-1);
  font-size: var(--text-caption);
  gap: var(--space-1);
  justify-content: center;
  border-radius: var(--radius-1);
  white-space: nowrap;
}

/*
 * 性能优化（PITFALLS #76 深度根治）：
 * 废除 <TransitionGroup name="folio-card"> 包装，改用原生标准 <div class="page-grid">。
 * 画页入场完全由 PageTile.vue 内部现代 CSS @starting-style 原生合成器补间接管，
 * 消除 60~120 页画卷展开与切换时的 FLIP 循环与 getBoundingClientRect 连环重排。
 */
</style>
