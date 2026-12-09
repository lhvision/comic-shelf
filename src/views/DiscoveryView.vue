<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import DiscoveryCard from '@/components/discovery/DiscoveryCard.vue'
import SegmentedTabs from '@/components/SegmentedTabs.vue'
import AppButton from '@/components/AppButton.vue'
import { useDiscovery } from '@/composables/useDiscovery'
import { useLazyWebMCP } from '@/composables/useLazyWebMCP'
import { useAuth } from '@/composables/useAuth'
import { formatDateTime, formatRelativeTime } from '@/utils/format'
import { getSourceBadge, getSourceName, getSourceShortName } from '@/utils/source'
import type { DiscoveryItem, DiscoverySource, DiscoveryTimeframe } from '@/types'

const router = useRouter()
const { canWrite } = useAuth()

// Composable top-level destructuring (DESIGN_NOTES §13)
const {
  source,
  timeframe,
  feed,
  loading,
  refreshing,
  error,
  ingestingMap,
  loadRanking,
  ingestComic,
} = useDiscovery()

useLazyWebMCP(
  () => import('@/composables/useDiscoveryWebMCP'),
  ({ useDiscoveryWebMCP }) =>
    useDiscoveryWebMCP({
      source,
      timeframe,
      feed,
      loadRanking,
      ingestComic,
      router,
    }),
)

const sourceTabs: { key: DiscoverySource; label: string; sub: string }[] = [
  { key: 'jm', label: getSourceName('jm'), sub: getSourceBadge('jm') },
  { key: 'picacg', label: getSourceName('picacg'), sub: getSourceBadge('picacg') },
]

const timeframeTabs = computed(() => {
  if (source.value === 'picacg') {
    return [
      { key: 'week' as const, label: '7天热门', sub: '周榜' },
      { key: 'month' as const, label: '30天热门', sub: '月榜' },
      { key: 'day' as const, label: '24小时榜', sub: '日榜' },
    ]
  }
  return [
    { key: 'week' as const, label: '本周必看', sub: '周榜' },
    { key: 'month' as const, label: '本月热门', sub: '月榜' },
    { key: 'day' as const, label: '今日精选', sub: '日榜' },
  ]
})

const pageSubtitle = computed(
  () =>
    `实时连接${getSourceShortName(source.value)}官方精选与排行，快速发现热门新刊并一键收录至本地书库`,
)

const items = computed<DiscoveryItem[]>(() => feed.value?.items || [])
const inLibraryCount = computed(() => items.value.filter((it) => it.in_library).length)
const totalCount = computed(() => items.value.length)

function selectSource(src: DiscoverySource) {
  if (loading.value || refreshing.value) return
  void loadRanking(src, timeframe.value, false)
}

function selectTab(tf: DiscoveryTimeframe) {
  if (loading.value || refreshing.value) return
  void loadRanking(source.value, tf, false)
}

function refreshCurrent() {
  if (refreshing.value || loading.value) return
  void loadRanking(source.value, timeframe.value, true)
}

onMounted(() => {
  if (!canWrite.value) {
    void router.replace('/')
    return
  }
  void loadRanking(source.value, timeframe.value, false)
})
</script>

<template>
  <div class="discovery-view container pt-fluid-6 pb-fluid-16 flex flex-col gap-fluid-6">
    <header class="flex flex-col gap-fluid-5 pb-fluid-5 border-b border-line">
      <div class="flex flex-col gap-1">
        <h1 class="font-display text-2xl font-bold text-ink-0 m-0 tracking-[-0.02em]">
          发现 · 官方精选
        </h1>
        <p class="text-sm text-ink-2 m-0">
          {{ pageSubtitle }}
        </p>
      </div>

      <div class="flex-between gap-4 flex-wrap">
        <div class="flex items-center gap-3 flex-wrap">
          <SegmentedTabs
            v-model="source"
            :items="sourceTabs"
            size="md"
            :disabled="loading || refreshing"
            aria-label="图源榜单"
            @change="selectSource"
          />
          <SegmentedTabs
            v-model="timeframe"
            :items="timeframeTabs"
            size="md"
            :disabled="loading || refreshing"
            aria-label="榜单周期"
            @change="selectTab"
          />
        </div>

        <div class="flex items-center gap-3 flex-wrap">
          <span
            v-if="feed?.updated_at"
            class="text-xs text-ink-2 tabular-nums"
            :title="`榜单缓存时间：${formatDateTime(feed.updated_at)}`"
          >
            更新于 {{ formatRelativeTime(feed.updated_at) }}
          </span>
          <span
            v-if="totalCount > 0"
            class="inline-flex items-center gap-1 py-badge-y px-badge-x rounded-1 bg-paper-1 border border-line font-mono text-caption text-ink-1 leading-[1.3]"
          >
            已收录 {{ inLibraryCount }} / {{ totalCount }}
          </span>
          <AppButton
            variant="ghost"
            size="sm"
            icon="refresh"
            :loading="refreshing"
            :disabled="loading"
            @click="refreshCurrent"
          >
            {{ refreshing ? '刷新中…' : '刷新榜单' }}
          </AppButton>
        </div>
      </div>
    </header>

    <!-- Inline Error Banner when switching timeframe fails with stale list -->
    <div
      v-if="error && items.length"
      class="inline-error-banner flex-between gap-3 py-2.5 px-4 rounded-2 bg-danger-soft text-danger text-xs"
      role="alert"
    >
      <span>更新发现榜单失败：{{ error }}</span>
      <AppButton variant="ghost" size="xs" @click="refreshCurrent">重试</AppButton>
    </div>

    <!-- Error State -->
    <section
      v-if="error && !items.length"
      class="p-fluid-12 flex flex-col items-center justify-center gap-4 border border-dashed border-line rounded-3 bg-paper-0 text-center"
      role="alert"
    >
      <p class="text-sm text-ink-1 m-0">获取发现榜单失败：{{ error }}</p>
      <AppButton variant="primary" size="md" @click="refreshCurrent"> 重新尝试 </AppButton>
    </section>

    <!-- Loading Skeletons -->
    <section v-else-if="loading && !items.length" class="discovery-grid">
      <div
        v-for="i in 10"
        :key="i"
        class="rounded-2 border border-line bg-paper-0 overflow-hidden flex flex-col"
      >
        <div class="aspect-[3/4.15] skeleton-shimmer"></div>
        <div class="p-3 flex flex-col gap-2">
          <div class="h-3.5 rounded-1 w-4/5 skeleton-shimmer"></div>
          <div class="h-3.5 rounded-1 w-1/2 skeleton-shimmer"></div>
          <div class="h-control-xs rounded-2 mt-2 skeleton-shimmer"></div>
        </div>
      </div>
    </section>

    <!-- Content Grid -->
    <section
      v-else-if="items.length"
      class="discovery-grid transition-opacity"
      :class="(loading || refreshing) && 'is-updating opacity-62 pointer-events-none'"
      :aria-busy="loading || refreshing"
    >
      <DiscoveryCard
        v-for="(item, index) in items"
        :key="item.id"
        :item="item"
        :rank="index + 1"
        :ingesting="Boolean(ingestingMap[item.source_id])"
        @ingest="ingestComic"
      />
    </section>

    <!-- Empty State -->
    <section
      v-else
      class="p-fluid-12 flex flex-col items-center justify-center gap-4 border border-dashed border-line rounded-3 bg-paper-0 text-center"
    >
      <p class="text-sm text-ink-1 m-0">暂无该榜单推荐条目</p>
      <AppButton variant="primary" size="md" @click="refreshCurrent"> 立即刷新 </AppButton>
    </section>
  </div>
</template>

<style scoped>
/* 双色 --mix 危险提示描边留在 scoped */
.inline-error-banner {
  border: 1px solid --mix(var(--danger), 35%, var(--line));
}

/* 三分支 if(media) 响应式榜单网格留在 scoped */
.discovery-grid {
  display: grid;
  grid-template-columns: if(
    media(width >= 1200px): repeat(5, 1fr); media(width <= 680px): repeat(2, 1fr);
      else: repeat(auto-fill, minmax(200px, 1fr));
  );
  gap: if(media(width <= 680px): var(--space-3); else: var(--space-5));
}

/* 纯 CSS 骨架屏平滑微光 (由 @property --shimmer-pos 驱动) */
.skeleton-shimmer {
  background: linear-gradient(
    90deg,
    var(--paper-1) calc(var(--shimmer-pos) - 25%),
    --mix(var(--paper-2), 65%) var(--shimmer-pos),
    var(--paper-1) calc(var(--shimmer-pos) + 25%)
  );
  animation: shimmer-sweep 1.8s var(--ease-out) infinite;
}

@keyframes shimmer-sweep {
  0% {
    --shimmer-pos: -30%;
  }
  100% {
    --shimmer-pos: 130%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .skeleton-shimmer {
    animation: none;
  }
}
</style>
