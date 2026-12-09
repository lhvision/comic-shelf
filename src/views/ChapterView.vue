<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { resolvePageCacheVersion } from '@/api/client'
import { useAuth } from '@/composables/useAuth'
import { useOfflineSync } from '@/composables/useOfflineSync'
import { useLastRead } from '@/composables/useLastRead'
import { useChapterNavigation } from '@/composables/useChapterNavigation'
import { useChapterPageInfo } from '@/composables/useChapterPageInfo'
import { useChapterManagement } from '@/composables/useChapterManagement'
import { useIdlePrefetch } from '@/composables/useIdlePrefetch'
import { useToast } from '@/composables/useToast'
import { defineLazyModal } from '@/composables/useLazyModal'
import { useChapterCache } from '@/composables/useChapterCache'
import { useComicDetail } from '@/composables/useComicDetail'
import ChapterSwitcher from '@/components/detail/ChapterSwitcher.vue'
import PageIndexGrid from '@/components/detail/PageIndexGrid.vue'
import CacheProgress from '@/components/CacheProgress.vue'
import Modal from '@/components/Modal.vue'
import AppButton from '@/components/AppButton.vue'
import AppDropdown from '@/components/AppDropdown.vue'
import { useLibraryStore } from '@/stores/library'
import type { CacheJob } from '@/types'

/** 章节子路由详情 —— 一本多话作品的「单个话」页面索引 */
const route = useRoute()
const router = useRouter()
const store = useLibraryStore()
const { toast } = useToast()
const { canWrite } = useAuth()
const { isOnline } = useOfflineSync()

const source = computed(() => (route.params.source as string) || 'jm')
const sourceId = computed(() => (route.params.sourceId as string) || '')
const chapterId = computed(() => (route.params.chapterId as string) || '')
const lastRead = useLastRead(source, sourceId)

// 声明 syncJobState 委托，解耦 useComicDetail 与 useChapterCache 的初始化依赖
let syncJobStateDelegate: ((job: CacheJob) => void) | undefined

const { detail, loading, isPlaceholder, loadError, load } = useComicDetail({
  source,
  sourceId,
  onLoaded: () => {
    setChapterById(chapterId.value)
    if (!activeChapter.value) router.replace(`/comic/${source.value}/${sourceId.value}`)
  },
  onFallback: () => setChapterById(chapterId.value),
  onSyncJobState: (job) => syncJobStateDelegate?.(job),
  onError: (e) => {
    toast(e instanceof Error ? e.message : String(e), 'error')
    router.replace(`/comic/${source.value}/${sourceId.value}`)
  },
})

const {
  chapters,
  lastReadPage,
  activeChapterLabel,
  visiblePages,
  remainingPages,
  showingRange,
  pageStep,
  canCollapse,
  loadMore,
  loadAll,
  collapse,
  setChapterById,
} = useChapterNavigation(detail, lastRead)

const activeChapterRef = computed(
  () => chapters.value.find((c) => c.id === chapterId.value) ?? null,
)

const { caching, runningChapterId, syncJobState, cacheChapter, onPageCached } = useChapterCache({
  source,
  sourceId,
  detail,
  chapters,
  activeChapterId: computed(() => activeChapterRef.value?.id),
  onRefresh: () => load(true, true),
})
syncJobStateDelegate = syncJobState

const {
  activeChapter,
  prevChapter,
  nextChapter,
  activeChapterCached,
  activeChapterTotal,
  chapterRange,
  isCurrentChapterCaching,
  readChapterLabel,
  cacheCurrentChapter,
  goToAlbum,
  goToChapter,
  startReadingChapter,
  goPrev,
  goNext,
} = useChapterPageInfo({
  source,
  sourceId,
  chapterId,
  chapters,
  detail,
  lastReadPage,
  caching,
  runningChapterId,
  cacheChapter,
  lastRead,
})

const {
  editOpen,
  chapterTitleInput,
  savingTitle,
  removeOpen,
  ackRemove,
  removing,
  replaceOpen,
  appendOpen,
  replaceModalEverOpened,
  appendModalEverOpened,
  chapterMoreOptions,
  onChapterMoreSelect,
  onModalLoadError,
  saveChapterTitle,
  confirmRemoveChapter,
} = useChapterManagement({
  source,
  sourceId,
  activeChapter,
  onDetailUpdated: (updated) => (detail.value = updated),
})

const ReplacePagesModal = defineLazyModal(
  () => import('@/components/detail/ReplacePagesModal.vue'),
  () => onModalLoadError('replace'),
)
const AppendPagesModal = defineLazyModal(
  () => import('@/components/detail/AppendPagesModal.vue'),
  () => onModalLoadError('append'),
)

watch(
  chapterId,
  (newId, oldId) => {
    setChapterById(chapterId.value)
    // 同作品内部切话时完整详情已在内存中，跳过冗余网络请求与多 MB IDB 回写
    if (oldId !== undefined && newId !== oldId && (!detail.value || isPlaceholder.value)) {
      void load(true)
    }
  },
  { immediate: true },
)

useIdlePrefetch(() => import('@/views/ReaderView.vue'))

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="chapter-view container relative isolate overflow-x-clip pt-fluid-6 pb-fluid-10">
    <div v-if="loading || (isPlaceholder && !loadError)" class="relative z-base grid gap-fluid-5">
      <div class="skeleton h-44" />
      <div class="skeleton h-120" />
    </div>

    <section
      v-else-if="isPlaceholder && loadError"
      class="surface relative z-base flex-between flex-wrap gap-4 p-fluid-5"
      role="alert"
    >
      <div>
        <strong class="block text-md text-ink-0">章节详情加载失败</strong>
        <p class="mt-1 text-sm text-ink-2">{{ loadError }}</p>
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
    </section>

    <template v-else-if="detail && activeChapter">
      <section
        class="chapter-head surface relative z-base grid gap-3.5 p-fluid-5 max-sm:p-3.5 max-sm:gap-3"
      >
        <div class="flex-between gap-3 min-w-0">
          <div class="flex items-center gap-2.5 min-w-0">
            <AppButton
              class="chapter-back"
              shape="circle"
              variant="ghost"
              size="md"
              icon="arrow-left"
              aria-label="返回本子详情"
              title="返回本子详情"
              @click="goToAlbum"
            />
            <p
              class="font-mono text-sm text-accent font-semibold tracking-[0.05em] whitespace-nowrap"
            >
              第 {{ activeChapter.index }} 話
            </p>
          </div>

          <div class="shrink-0">
            <CacheProgress
              :cached="activeChapterCached"
              :total="activeChapterTotal"
              :running="isCurrentChapterCaching"
            />
          </div>
        </div>

        <div class="grid gap-1">
          <h1
            class="font-display text-xl max-sm:text-lg leading-tight text-ink-0 wrap-anywhere"
            :title="activeChapter.title || `第 ${activeChapter.index} 話`"
          >
            {{ activeChapter.title || `第 ${activeChapter.index} 話` }}
          </h1>
          <p class="font-mono text-xs max-sm:text-caption text-ink-2 leading-snug wrap-anywhere">
            {{ activeChapter.index }} / {{ chapters.length }} 话 · {{ activeChapter.page_count }} 页
            · {{ chapterRange }} · 本子「{{ detail.meta.title }}」
          </p>
        </div>

        <div
          class="flex items-center gap-2.5 flex-wrap max-sm:items-stretch max-sm:gap-2 max-sm:w-full"
        >
          <AppButton
            class="max-sm:flex-1 max-sm:min-w-0 max-sm:min-h-control-md max-sm:text-sm max-sm:justify-center"
            variant="primary"
            size="sm"
            type="button"
            :title="readChapterLabel"
            @click="startReadingChapter"
          >
            {{ readChapterLabel }}
          </AppButton>

          <AppButton
            v-if="canWrite && activeChapterCached < activeChapterTotal"
            class="max-sm:flex-1 max-sm:min-w-0 max-sm:min-h-control-md max-sm:text-sm max-sm:justify-center"
            variant="secondary"
            size="sm"
            type="button"
            :disabled="caching"
            :title="
              isCurrentChapterCaching
                ? '本话存档进行中...'
                : caching
                  ? '已有其他存档任务在进行中'
                  : '存档本话所有画页'
            "
            @click="cacheCurrentChapter"
          >
            {{ isCurrentChapterCaching ? '存档中…' : caching ? '排队中…' : '存档本话' }}
          </AppButton>

          <div
            v-if="canWrite && isOnline && !store.isOffline"
            class="flex items-center gap-2 ml-auto max-sm:ml-0 max-sm:shrink-0"
          >
            <AppDropdown :options="chapterMoreOptions" align="end" @select="onChapterMoreSelect">
              <template #trigger="{ open, triggerAttrs }">
                <AppButton
                  v-bind="triggerAttrs"
                  variant="ghost"
                  size="sm"
                  shape="square"
                  class="more-trigger"
                  :class="{ 'is-open': open }"
                  type="button"
                  icon="more"
                  aria-label="更多章节操作"
                  title="更多章节操作"
                />
              </template>
            </AppDropdown>
          </div>
        </div>

        <div
          v-if="chapters.length > 1"
          class="flex items-center gap-3 max-sm:gap-2 border-t border-line mt-1 pt-3 min-w-0"
        >
          <AppButton
            class="max-sm:flex-[0_0_var(--control-md)] max-sm:min-w-control-md max-sm:min-h-control-md max-sm:p-0 max-sm:justify-center"
            variant="ghost"
            size="sm"
            type="button"
            icon="arrow-left"
            :disabled="!prevChapter"
            aria-label="上一话"
            title="上一话 (快捷键 [ )"
            @click="goPrev"
          >
            <span class="max-sm:hidden">上一话</span>
          </AppButton>

          <ChapterSwitcher
            class="flex flex-auto min-w-0"
            :chapters="chapters"
            :active-id="activeChapter.id"
            in-pager
            @change="goToChapter"
          />

          <AppButton
            class="max-sm:flex-[0_0_var(--control-md)] max-sm:min-w-control-md max-sm:min-h-control-md max-sm:p-0 max-sm:justify-center"
            variant="ghost"
            size="sm"
            type="button"
            icon="arrow-right"
            icon-position="right"
            :disabled="!nextChapter"
            aria-label="下一话"
            title="下一话 (快捷键 ] )"
            @click="goNext"
          >
            <span class="max-sm:hidden">下一话</span>
          </AppButton>
        </div>
      </section>

      <PageIndexGrid
        :source="source"
        :source-id="sourceId"
        :chapter-label="activeChapterLabel"
        :chapter-start="activeChapter.start"
        :chapter-id="activeChapter.id"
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

      <!-- 修改章节名称弹窗 -->
      <Modal
        :open="editOpen"
        :title="`编辑第 ${activeChapter.index} 话名称`"
        :prevent-close="savingTitle"
        @cancel="!savingTitle && (editOpen = false)"
      >
        <form id="edit-chap-form" class="flex flex-col gap-2" @submit.prevent="saveChapterTitle">
          <label class="form-label" for="chap-title-input">章节名称</label>
          <input
            id="chap-title-input"
            v-model="chapterTitleInput"
            class="field-input"
            type="text"
            placeholder="例如：第 1 话 · 初始篇"
            maxlength="100"
            :disabled="savingTitle"
          />
        </form>

        <template #footer>
          <AppButton
            variant="ghost"
            size="sm"
            type="button"
            :disabled="savingTitle"
            @click="!savingTitle && (editOpen = false)"
          >
            取消
          </AppButton>
          <AppButton
            variant="primary"
            size="sm"
            type="submit"
            form="edit-chap-form"
            :loading="savingTitle"
            :disabled="savingTitle"
          >
            {{ savingTitle ? '保存中…' : '保存' }}
          </AppButton>
        </template>
      </Modal>

      <!-- 删除章节二次确认弹窗 -->
      <Modal
        :open="removeOpen"
        :title="`删除《${activeChapter.title || `第 ${activeChapter.index} 话`}》？`"
        :prevent-close="removing"
        @cancel="!removing && (removeOpen = false)"
      >
        <p class="text-ink-1 text-sm leading-relaxed">
          该操作将永久删除本章节所有本地页面（共
          {{ activeChapter.page_count }} 页）以及该话专属缩略图。
          删除后后续章节的序号与全书页码将自动单调重排，此操作不可撤销。
        </p>

        <label class="paper-card flex items-start gap-2 mt-4 p-3 text-xs text-ink-1 cursor-pointer">
          <input v-model="ackRemove" type="checkbox" :disabled="removing" />
          <span>我已了解此操作不可撤销，确认永久删除该话所有页面</span>
        </label>

        <template #footer>
          <AppButton
            variant="ghost"
            size="sm"
            type="button"
            :disabled="removing"
            @click="!removing && (removeOpen = false)"
          >
            取消
          </AppButton>
          <AppButton
            variant="danger"
            size="sm"
            type="button"
            :disabled="!ackRemove || removing"
            :loading="removing"
            @click="confirmRemoveChapter"
          >
            {{ removing ? '正在删除…' : '确认删除' }}
          </AppButton>
        </template>
      </Modal>

      <!-- 重新装订本话弹窗 -->
      <ReplacePagesModal
        v-if="replaceModalEverOpened || replaceOpen"
        :open="replaceOpen"
        :meta="detail.meta"
        :initial-chapter-id="activeChapter.id"
        @cancel="replaceOpen = false"
        @replaced="
          () => {
            replaceOpen = false
            load(true)
          }
        "
      />

      <!-- 在本话追加画页弹窗 -->
      <AppendPagesModal
        v-if="appendModalEverOpened || appendOpen"
        :open="appendOpen"
        :meta="detail.meta"
        :initial-chapter-id="activeChapter.id"
        initial-append-type="current"
        @cancel="appendOpen = false"
        @appended="
          () => {
            appendOpen = false
            load(true)
          }
        "
      />
    </template>
  </div>
</template>

<style scoped>
/* 抬升子组件 PageIndexGrid 叠放层序，与本页主区保持同一 z-index */
:deep(.page-section) {
  position: relative;
  z-index: var(--z-base);
}

/* 覆写 AppButton 无层 .btn-shape-square.btn-sm 尺寸，保证移动端 44px 触控热区 */
@media (width <= 680px) {
  .more-trigger {
    --btn-size: var(--control-md);
  }
}
</style>
