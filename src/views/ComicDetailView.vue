<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, reactive, ref, watch } from 'vue'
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
import type { CacheJob, ComicSource } from '@/types'

const EditMetadataModal = defineAsyncComponent(
  () => import('@/components/detail/EditMetadataModal.vue'),
)
const AppendPagesModal = defineAsyncComponent(
  () => import('@/components/detail/AppendPagesModal.vue'),
)
const ReplacePagesModal = defineAsyncComponent(
  () => import('@/components/detail/ReplacePagesModal.vue'),
)
const ChapterGroupsModal = defineAsyncComponent(
  () => import('@/components/detail/ChapterGroupsModal.vue'),
)
const DirectPassModal = defineAsyncComponent(
  () => import('@/components/detail/DirectPassModal.vue'),
)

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
const skeletonCount = computed(() =>
  isMulti.value
    ? Math.max(1, Math.min(chapters.value.length, 24))
    : Math.max(1, Math.min(detail.value?.meta.page_count || 12, 24)),
)
const suppressIndexEntry = ref(isPlaceholder.value)
watch(isPlaceholder, (placeholder, prev) => {
  if (placeholder) {
    suppressIndexEntry.value = true
  } else if (prev) {
    if (typeof requestAnimationFrame === 'function') {
      // 双帧释放：确保真实目录卡片首帧绘制在 data-skip-entry='true' 期间完成，再恢复后续“再展开”的入场过渡
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (!isPlaceholder.value) {
            suppressIndexEntry.value = false
          }
        })
      })
    } else {
      suppressIndexEntry.value = false
    }
  }
})
const initialAppendType = ref<'current' | 'new'>('current')
const directPassOpen = ref(false)
// 5 个重型管理弹窗仅在首次打开时按需拉取与挂载，随后保留实例以维持关闭过渡动画与焦点归还
const mountedModals = reactive({
  edit: false,
  append: false,
  replace: false,
  groups: false,
  directPass: false,
})
watch([editOpen, appendOpen, replaceOpen, groupsOpen, directPassOpen], ([e, a, r, g, d]) => {
  if (e) mountedModals.edit = true
  if (a) mountedModals.append = true
  if (r) mountedModals.replace = true
  if (g) mountedModals.groups = true
  if (d) mountedModals.directPass = true
})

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
        :can-write="canWrite && isOnline && !store.isOffline"
        :loading="isPlaceholder"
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
        class="detail-index-loading"
        aria-live="polite"
        aria-busy="true"
      >
        <div class="detail-index-loading__head">
          <div>
            <h2>{{ isMulti ? '章节目录' : '页面索引' }}</h2>
          </div>
          <p>{{ isMulti ? '正在载入章节目录与存档进度…' : '正在载入页面索引…' }}</p>
        </div>

        <div v-if="isMulti" class="detail-chapter-skeleton-grid" aria-hidden="true">
          <div v-for="slot in skeletonCount" :key="slot" class="detail-chapter-skeleton-card">
            <div class="skeleton detail-chapter-skeleton-cover" />
            <div class="detail-chapter-skeleton-info">
              <div class="skeleton detail-chapter-skeleton-line is-eyebrow" />
              <div class="skeleton detail-chapter-skeleton-line is-title" />
              <div class="skeleton detail-chapter-skeleton-line is-meta" />
            </div>
          </div>
        </div>

        <template v-else>
          <div class="detail-page-skeleton-meta" aria-hidden="true">
            <div class="skeleton detail-page-skeleton-note" />
          </div>
          <div class="detail-page-skeleton-grid" aria-hidden="true">
            <div
              v-for="slot in skeletonCount"
              :key="slot"
              class="skeleton detail-page-skeleton-tile"
            />
          </div>
        </template>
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
        :can-write="canWrite && isOnline && !store.isOffline"
        :cache-version="resolvePageCacheVersion(detail.meta)"
        :skip-entry-animation="suppressIndexEntry"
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
        :skip-entry-animation="suppressIndexEntry"
        @page-cached="onPageCached"
        @load-more="loadMore"
        @load-all="loadAll"
        @collapse="collapse"
      />

      <EditMetadataModal
        v-if="mountedModals.edit || editOpen"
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
        v-if="mountedModals.append || appendOpen"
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
        v-if="mountedModals.replace || replaceOpen"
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
        v-if="mountedModals.groups || groupsOpen"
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
        v-if="mountedModals.directPass || directPassOpen"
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
.detail-index-loading,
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

.detail-index-loading {
  margin-top: var(--space-8);
}

.detail-index-loading__head {
  display: flex;
  justify-content: space-between;
  align-items: end;
  gap: var(--space-4);
  padding-bottom: var(--space-4);
  border-bottom: 1px solid var(--line);
}

.detail-index-loading__head h2 {
  margin-top: var(--space-1);
  font-size: var(--text-2xl);
}

.detail-index-loading__head p {
  margin: 0;
  color: var(--ink-2);
  font-size: var(--text-sm);
}

.detail-chapter-skeleton-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(20rem, 100%), 1fr));
  gap: var(--space-4);
  margin-top: var(--space-5);
}

.detail-chapter-skeleton-card {
  display: grid;
  grid-template-columns: if(
    media(width <= 480px): minmax(4.2rem, 0.7fr) minmax(0, 1fr); else: minmax(4.6rem, 0.62fr)
      minmax(0, 1fr)
  );
  gap: var(--space-3);
  align-items: center;
  padding: var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-2);
  background: var(--paper-0);
  box-shadow: var(--shadow-1);
}

.detail-chapter-skeleton-cover {
  aspect-ratio: 3 / 4.15;
  border-radius: var(--radius-1);
}

.detail-chapter-skeleton-info {
  min-width: 0;
  display: grid;
  gap: var(--space-2);
}

.detail-chapter-skeleton-line {
  border-radius: var(--radius-1);
}

.detail-chapter-skeleton-line.is-eyebrow {
  width: 38%;
  height: 0.7rem;
}

.detail-chapter-skeleton-line.is-title {
  width: 84%;
  height: 0.95rem;
}

.detail-chapter-skeleton-line.is-meta {
  width: 54%;
  height: 0.75rem;
}

.detail-page-skeleton-meta {
  display: flex;
  align-items: center;
  margin-top: var(--space-3);
}

.detail-page-skeleton-note {
  width: 10rem;
  height: 1.15rem;
  border-radius: var(--radius-1);
}

.detail-page-skeleton-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(7.5rem, 30vw), 1fr));
  gap: var(--space-4);
  margin-top: var(--space-5);
}

.detail-page-skeleton-tile {
  aspect-ratio: 3 / 4.15;
  border: 1px solid var(--line);
  border-radius: var(--radius-2);
}

@media (width <= 680px) {
  .detail-chapter-skeleton-grid {
    grid-template-columns: 1fr;
  }

  .detail-index-loading__head {
    align-items: start;
    flex-direction: column;
    gap: var(--space-2);
  }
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
