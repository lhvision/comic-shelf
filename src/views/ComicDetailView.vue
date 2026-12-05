<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { pageFileUrl, resolvePageCacheVersion } from '@/api/client'
import { useLastRead } from '@/composables/useLastRead'
import { useChapterNavigation } from '@/composables/useChapterNavigation'
import { useIdlePrefetch } from '@/composables/useIdlePrefetch'
import { useToast } from '@/composables/useToast'
import { useLibraryStore } from '@/stores/library'
import { useAuth } from '@/composables/useAuth'
import { useOfflineSync } from '@/composables/useOfflineSync'
import { useChapterCache } from '@/composables/useChapterCache'
import { useComicDetail } from '@/composables/useComicDetail'
import { useComicDetailActions } from '@/composables/useComicDetailActions'
import CoverCarousel from '@/components/CoverCarousel.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import { calculateProgressPercent } from '@/utils/progress'
import DetailActionBar from '@/components/detail/DetailActionBar.vue'
import ChapterIndex from '@/components/detail/ChapterIndex.vue'
import MetadataPanel from '@/components/MetadataPanel.vue'
import PageIndexGrid from '@/components/detail/PageIndexGrid.vue'
import EditMetadataModal from '@/components/detail/EditMetadataModal.vue'
import AppendPagesModal from '@/components/detail/AppendPagesModal.vue'
import ReplacePagesModal from '@/components/detail/ReplacePagesModal.vue'
import ChapterGroupsModal from '@/components/detail/ChapterGroupsModal.vue'
import DirectPassModal from '@/components/detail/DirectPassModal.vue'
import type { CacheJob, ComicSource } from '@/types'

/**
 * 本子详情页 —— 编排封面轮播 / 元数据 / 操作栏 / 章节目录 / 页面索引。
 *
 * 遵循 docs/agents/frontend.md 规范：
 * - 视图轻量化（View Thinness：常规建议 ≤150 行、重编排硬上限 ≤250 行）；
 * - 页面只做编排，状态与计算下沉至 composables；
 * - 契约自解释与顶层精准解构。
 */
const route = useRoute()
const router = useRouter()
const store = useLibraryStore()
const { toast } = useToast()
const { canWrite, isDirectPass } = useAuth()
const { isOnline } = useOfflineSync()

const source = computed<ComicSource>(() => String(route.params.source) as ComicSource)
const sourceId = computed(() => String(route.params.sourceId))

const lastRead = useLastRead(source, sourceId)

// 声明 syncJobState 委托，解耦 useComicDetail 与 useChapterCache 的初始化依赖
let syncJobStateDelegate: ((job: CacheJob) => void) | undefined

const { detail, loading, isPlaceholder, loadError, load } = useComicDetail({
  source,
  sourceId,
  onLoaded: (data) => {
    const pageCount = data.meta.page_count ?? 0
    if (pageCount > 0) {
      const targetPage = lastReadPage.value || 1
      const targetRecord = data.meta.pages?.find((p) => p.index === targetPage)
      const preloadImg = new Image()
      preloadImg.decoding = 'async'
      preloadImg.fetchPriority = 'low'
      preloadImg.src = pageFileUrl(source.value, sourceId.value, targetPage, {
        ext: targetRecord?.ext,
        v: resolvePageCacheVersion(data.meta),
      })
    }
  },
  onSyncJobState: (job) => syncJobStateDelegate?.(job),
  onError: (err) => {
    toast(err instanceof Error ? err.message : String(err), 'error')
    router.replace('/')
  },
})

const {
  chapters,
  chapterCache,
  lastReadPage,
  visiblePages,
  remainingPages,
  showingRange,
  lastReadLabel,
  lastReadChapter,
  pageStep,
  canCollapse,
  chapterForPage,
  loadMore,
  loadAll,
  collapse,
} = useChapterNavigation(detail, lastRead)

const {
  caching,
  runningChapterId,
  syncJobState,
  cacheAll,
  cacheChapter: handleCacheChapter,
  onPageCached,
} = useChapterCache({
  source,
  sourceId,
  detail,
  chapters,
  onRefresh: () => load(true, true),
})
syncJobStateDelegate = syncJobState

const {
  refreshing,
  editOpen,
  appendOpen,
  replaceOpen,
  groupsOpen,
  hasMultipleGroups,
  availableGroups,
  selectedGroups,
  restoreScrollPosition,
  removeComic,
  refreshMetadata,
  goBack,
  startReading,
} = useComicDetailActions({
  source,
  sourceId,
  detail,
  chapters,
  lastReadPage,
  chapterForPage: (page) => (isPlaceholder.value ? null : chapterForPage(page)),
  load,
  lastRead,
  cacheAll,
  cacheChapter: handleCacheChapter,
})

const isMulti = computed(() => (chapters.value?.length ?? 0) > 1)
const initialAppendType = ref<'current' | 'new'>('current')
const directPassOpen = ref(false)

const cachePercent = computed(() => {
  if (!detail.value) return 0
  return calculateProgressPercent(detail.value.cached_pages, detail.value.meta.page_count)
})

useIdlePrefetch(() => import('@/views/ReaderView.vue'))

onMounted(async () => {
  restoreScrollPosition()
  await load()
  restoreScrollPosition()
})
</script>

<template>
  <div class="detail-view container">
    <div v-if="loading" class="detail-loading">
      <div class="skeleton detail-skeleton" />
      <div class="skeleton meta-skeleton" />
    </div>

    <template v-else-if="detail">
      <div class="detail-hero surface">
        <AppButton
          v-if="!isDirectPass"
          class="detail-back"
          shape="circle"
          variant="ghost"
          size="md"
          icon="arrow-left"
          aria-label="返回书库"
          title="返回书库"
          @click="goBack"
        />
        <CoverCarousel
          class="detail-carousel"
          :covers="detail.cover_paths"
          :title="detail.meta.title"
        />
        <MetadataPanel
          class="detail-meta"
          :meta="detail.meta"
          :mirrors="detail.mirrors"
          :loading="isPlaceholder"
        />
      </div>

      <DetailActionBar
        :title="detail.meta.title"
        :last-read="lastReadPage"
        :last-read-label="lastReadLabel"
        :cache-percent="cachePercent"
        :caching="caching"
        :refreshing="refreshing"
        :cache-complete="detail.cache_complete"
        :cached-pages="detail.cached_pages"
        :page-count="detail.meta.page_count"
        :can-write="canWrite && isOnline && !store.isOffline && !isPlaceholder"
        :source="source"
        :custom-pages="detail.meta.custom_pages"
        :has-multiple-groups="hasMultipleGroups"
        @start-reading="startReading"
        @cache-all="cacheAll"
        @refresh-metadata="refreshMetadata"
        @remove-comic="removeComic"
        @edit-metadata="editOpen = true"
        @manage-groups="groupsOpen = true"
        @append-pages="
          () => {
            initialAppendType = 'current'
            appendOpen = true
          }
        "
        @replace-pages="replaceOpen = true"
        @share-direct="directPassOpen = true"
      />

      <section v-if="isPlaceholder && loadError" class="detail-index-state surface" role="alert">
        <div class="detail-index-state__error">
          <AppIcon name="info" size="md" class="detail-index-state__icon" />
          <div class="detail-index-state__copy">
            <strong>详情加载失败</strong>
            <p>{{ loadError }}</p>
          </div>
          <AppButton
            variant="primary"
            size="sm"
            icon="refresh"
            type="button"
            @click="load(false, true)"
          >
            重试加载
          </AppButton>
        </div>
      </section>

      <section
        v-else-if="isPlaceholder"
        class="detail-index-state surface"
        aria-live="polite"
        aria-busy="true"
      >
        <div class="detail-index-state__head">
          <h2>{{ isMulti ? '章节目录' : '页面索引' }}</h2>
          <p>{{ isMulti ? '正在载入章节目录与存档进度…' : '正在载入页面索引…' }}</p>
        </div>
        <div class="detail-index-skeleton-grid" aria-hidden="true">
          <div v-for="slot in 6" :key="slot" class="skeleton detail-index-skeleton-card" />
        </div>
      </section>

      <ChapterIndex
        v-else-if="isMulti"
        :source="source"
        :source-id="sourceId"
        :chapters="chapters"
        :chapter-cache="chapterCache"
        :running="caching"
        :running-chapter-id="runningChapterId"
        :initial-visible-chapter="lastReadChapter?.index"
        :can-write="canWrite && isOnline && !store.isOffline && !isPlaceholder"
        :cache-version="resolvePageCacheVersion(detail.meta)"
        @cache-chapter="handleCacheChapter"
        @add-chapter="
          () => {
            initialAppendType = 'new'
            appendOpen = true
          }
        "
      />

      <PageIndexGrid
        v-else
        :source="source"
        :source-id="sourceId"
        :pages="visiblePages"
        :remaining-pages="remainingPages"
        :page-step="pageStep"
        :showing-range="showingRange"
        :can-collapse="canCollapse"
        :cache-version="resolvePageCacheVersion(detail.meta)"
        @page-cached="onPageCached"
        @load-more="loadMore"
        @load-all="loadAll"
        @collapse="collapse"
      />

      <EditMetadataModal
        :open="editOpen"
        :meta="detail.meta"
        @cancel="editOpen = false"
        @saved="
          () => {
            editOpen = false
            load(true)
          }
        "
      />

      <AppendPagesModal
        :open="appendOpen"
        :meta="detail.meta"
        :initial-append-type="initialAppendType"
        @cancel="appendOpen = false"
        @appended="
          () => {
            appendOpen = false
            load(true)
          }
        "
      />

      <ReplacePagesModal
        :open="replaceOpen"
        :meta="detail.meta"
        @cancel="replaceOpen = false"
        @replaced="
          () => {
            replaceOpen = false
            load(true)
            store.load()
          }
        "
      />

      <ChapterGroupsModal
        :open="groupsOpen"
        :source="source"
        :source-id="sourceId"
        :available-groups="availableGroups"
        :selected-groups="selectedGroups"
        @cancel="groupsOpen = false"
        @updated="
          () => {
            groupsOpen = false
            load(true)
            store.load()
          }
        "
      />

      <DirectPassModal
        v-model:open="directPassOpen"
        :source="source"
        :source-id="sourceId"
        :title="detail.meta.title"
        :page-count="detail.meta.page_count"
        :last-read="lastReadPage"
      />
    </template>
  </div>
</template>

<style scoped>
.detail-view {
  position: relative;
  isolation: isolate;
  overflow-x: clip;
  padding-block: var(--space-6) var(--space-10);
}

.detail-hero,
.detail-loading,
.detail-index-state,
:deep(.detail-actions),
:deep(.chapter-index),
:deep(.page-section) {
  position: relative;
  z-index: 1;
}

.detail-back {
  position: absolute;
  top: var(--space-3);
  left: var(--space-3);
  z-index: 2;
}

.detail-loading {
  display: grid;
  gap: var(--space-5);
}

.detail-skeleton {
  height: 30rem;
}

.meta-skeleton {
  height: 14rem;
}

.detail-hero {
  position: relative;
  display: grid;
  grid-template-columns: if(
    media(width <= 960px): minmax(0, 1fr); else: minmax(0, 1.12fr) minmax(18rem, 0.88fr);
  );
  align-items: center;
  overflow: hidden;
  padding: if(media(width <= 680px): var(--space-3); else: var(--space-5));
}

.detail-carousel {
  min-width: 0;
}

.detail-meta {
  min-width: 0;
  max-width: 100%;
  padding: if(media(width <= 680px): var(--space-4) var(--space-2); else: var(--space-5));
  border-left: if(media(width <= 960px): 0; else: 1px solid var(--line));
  border-top: if(media(width <= 960px): 1px solid var(--line); else: 0);
}

.detail-index-state {
  margin-top: var(--space-8);
  padding: var(--space-5);
}

.detail-index-state__head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding-bottom: var(--space-4);
  border-bottom: 1px solid var(--line);
}

.detail-index-state__head h2 {
  font-size: var(--text-2xl);
  margin: 0;
}

.detail-index-state__head p {
  margin: 0;
  color: var(--ink-2);
  font-size: var(--text-sm);
}

.detail-index-skeleton-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(20rem, 100%), 1fr));
  gap: var(--space-4);
  margin-top: var(--space-5);
}

.detail-index-skeleton-card {
  height: 6.25rem;
  border-radius: var(--radius-2);
}

.detail-index-state__error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-4);
}

.detail-index-state__icon {
  color: var(--accent);
  flex-shrink: 0;
}

.detail-index-state__copy {
  flex: 1 1 16rem;
  min-width: 0;
}

.detail-index-state__copy strong {
  display: block;
  font-size: var(--text-md);
  color: var(--ink-0);
}

.detail-index-state__copy p {
  margin: var(--space-1) 0 0;
  font-size: var(--text-sm);
  color: var(--ink-2);
}
</style>
