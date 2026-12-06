<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue'
import ChapterCard from '@/components/detail/ChapterCard.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import {
  getExpandedChapterCount,
  setExpandedChapterCount,
} from '@/composables/useChapterNavigation'
import { usePaginationFold, DEFAULT_LOAD_ALL_CAP } from '@/composables/usePaginationFold'
import type { Chapter } from '@/types'

const CHAPTER_CHUNK_STEP = 24

/**
 * 详情页「章节目录」整段 —— 多章节作品在详情页不铺开几千页，而是按章节
 * 摆成目录卡片；每张卡片（封面 + 章节信息）点击进入对应章节子路由。
 *
 * 性能优化（ADR 0010）：面对 518074 等 152 话的长篇，采用分批增量折叠渲染（默认首屏 24 话），
 * 彻底废除基于长距离 useIntersectionObserver 的贪婪无限滚动，提供可控的手动步进、全量展开与一键收起。
 */
const props = withDefaults(
  defineProps<{
    source: string
    sourceId: string
    chapters: Chapter[]
    /** 每话已本地缓存的页数（chapterId -> cachedPages） */
    chapterCache?: Record<string, number>
    /** 是否正在后台缓存中 */
    running?: boolean
    /** 当前正在缓存的 chapterId（若为整本缓存则为 null） */
    runningChapterId?: string | null
    /** 读者上次读到的章节序号（确保初始可见区间覆盖该章节） */
    initialVisibleChapter?: number
    /** 是否拥有编辑权限（馆长在线） */
    canWrite?: boolean
    /** 缓存穿透版本标识（重装页或分组调整后附带至章节封面 URL） */
    cacheVersion?: string
    /** 从占位骨架无缝切入时跳过首屏 @starting-style 入场弹跳 */
    skipEntryAnimation?: boolean
  }>(),
  {
    chapterCache: () => ({}),
    running: false,
    runningChapterId: null,
    initialVisibleChapter: 1,
    canWrite: false,
    cacheVersion: undefined,
    skipEntryAnimation: false,
  },
)

const emit = defineEmits<{
  cacheChapter: [chapterId: string]
  addChapter: []
}>()

const comicKey = computed(() => `${props.source}/${props.sourceId}`)
const indexWrapEl = useTemplateRef<HTMLElement>('indexWrapEl')

const baseStepCount = computed(() => {
  const target = props.initialVisibleChapter || 1
  return Math.max(CHAPTER_CHUNK_STEP, Math.ceil(target / CHAPTER_CHUNK_STEP) * CHAPTER_CHUNK_STEP)
})

const initialCount = computed(() => {
  const remembered = getExpandedChapterCount(comicKey.value) || 0
  const needed = Math.max(baseStepCount.value, remembered)
  return Math.max(CHAPTER_CHUNK_STEP, Math.ceil(needed / CHAPTER_CHUNK_STEP) * CHAPTER_CHUNK_STEP)
})

const {
  visibleItems: visibleChapters,
  remainingCount,
  canCollapse,
  loadMore,
  loadAll,
  collapse,
  reset,
} = usePaginationFold({
  items: () => props.chapters,
  step: CHAPTER_CHUNK_STEP,
  initialStep: baseStepCount.value,
  loadAllCap: DEFAULT_LOAD_ALL_CAP,
  scrollTarget: indexWrapEl,
  onChange: (count) => setExpandedChapterCount(comicKey.value, count),
})

reset(initialCount.value)

watch(
  () => [props.chapters.length, comicKey.value],
  () => {
    reset(initialCount.value)
  },
)
</script>

<template>
  <section ref="indexWrapEl" class="chapter-index" aria-labelledby="chapter-index-title">
    <div class="chapter-index-head">
      <div>
        <h2 id="chapter-index-title">章节目录</h2>
      </div>
      <div class="chapter-index-head-actions">
        <p>共 {{ chapters.length }} 话 · 点击进入对应话的页面索引</p>
        <AppButton
          v-if="canWrite"
          variant="ghost"
          size="sm"
          icon="plus"
          type="button"
          title="为本作品追加新一话章节"
          @click="emit('addChapter')"
        >
          追加新话
        </AppButton>
      </div>
    </div>

    <div class="chapter-grid" :data-skip-entry="skipEntryAnimation ? 'true' : undefined">
      <ChapterCard
        v-for="chapter in visibleChapters"
        :key="chapter.id"
        :source="source"
        :source-id="sourceId"
        :chapter="chapter"
        :cached-pages="chapterCache?.[chapter.id] ?? 0"
        :running="running && (!runningChapterId || runningChapterId === chapter.id)"
        :busy="running"
        :cache-version="cacheVersion"
        @cache="emit('cacheChapter', $event)"
      />
    </div>

    <!-- 底部章节展开/收整控制条 -->
    <div v-if="remainingCount > 0 || canCollapse" class="chapter-load-more-section surface">
      <div class="chapter-sentinel-info">
        <AppIcon name="archive" size="sm" class="chapter-sentinel-icon" />
        <span class="chapter-sentinel-note">
          已展现 {{ visibleChapters.length }} / {{ chapters.length }} 话
          <template v-if="remainingCount > 0">（余 {{ remainingCount }} 话已折叠）</template>
          <template v-else>（全目录已展开）</template>
        </span>
      </div>

      <div class="chapter-more-actions">
        <AppButton
          v-if="remainingCount > 0"
          variant="primary"
          size="sm"
          icon="chevron-down"
          type="button"
          @click="loadMore"
        >
          再展开 {{ Math.min(CHAPTER_CHUNK_STEP, remainingCount) }} 话
        </AppButton>
        <AppButton
          v-if="remainingCount > 0"
          variant="ghost"
          size="sm"
          icon="book-open"
          type="button"
          @click="loadAll()"
        >
          展开全部
        </AppButton>
        <AppButton
          v-if="canCollapse"
          variant="ghost"
          size="sm"
          icon="chevron-up"
          type="button"
          @click="collapse"
        >
          收起目录
        </AppButton>
      </div>
    </div>
  </section>
</template>

<style scoped>
.chapter-index {
  margin-top: var(--space-8);
}

.chapter-index-head {
  display: flex;
  justify-content: space-between;
  align-items: end;
  gap: var(--space-4);
  padding-bottom: var(--space-4);
  border-bottom: 1px solid var(--line);
}

.chapter-index-head h2 {
  margin-top: var(--space-1);
  font-size: var(--text-2xl);
}

.chapter-index-head-actions {
  display: flex;
  align-items: center;
  gap: var(--space-4);
  flex-wrap: wrap;
}

.chapter-index-head-actions > p {
  color: var(--ink-2);
  font-size: var(--text-sm);
  margin: 0;
}

.chapter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(20rem, 100%), 1fr));
  gap: var(--space-4);
  margin-top: var(--space-5);
}

.chapter-load-more-section {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3);
  margin-top: var(--space-6);
  padding: var(--space-3) var(--space-5);
  border-radius: var(--radius-2);
  border: 1px dashed var(--line);
  background: --mix(var(--paper-0), 88%, var(--paper-1));
}

.chapter-sentinel-info {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--ink-2);
  font-size: var(--text-sm);
}

.chapter-sentinel-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.chapter-sentinel-note {
  letter-spacing: 0.01em;
}

.chapter-more-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

@media (width <= 680px) {
  .chapter-grid {
    grid-template-columns: 1fr;
  }

  .chapter-index-head {
    align-items: start;
    flex-direction: column;
    gap: var(--space-2);
  }

  .chapter-load-more-section {
    flex-direction: column;
    align-items: stretch;
    text-align: center;
  }

  .chapter-sentinel-info {
    justify-content: center;
  }

  .chapter-more-actions {
    flex-direction: column;
    width: 100%;
  }

  .chapter-more-actions .btn {
    width: 100%;
    min-height: 44px;
    justify-content: center;
  }
}

/* 
 * 性能优化（PITFALLS #76 深度根治）：
 * 废除 <TransitionGroup name="chapter-card"> 包装，改用原生标准 <div class="chapter-grid">。
 * 章节卡片入场完全由 ChapterCard.vue 内部现代 CSS @starting-style 原生合成器补间接管，
 * 消除长篇漫画展开目录时的 FLIP 循环与 getBoundingClientRect 连环重排。
 */
</style>
