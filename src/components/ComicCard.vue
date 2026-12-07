<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { LibrarySummary } from '@/types'
import FavoriteButton from '@/components/FavoriteButton.vue'
import CacheProgress from '@/components/CacheProgress.vue'
import AppTextClamp from '@/components/AppTextClamp.vue'
import AppChip from '@/components/AppChip.vue'
import { api, coverSrcset, pageFileUrl } from '@/api/client'
import { useCoverTransition } from '@/composables/useCoverTransition'
import { useAuth } from '@/composables/useAuth'
import { useTouchDevice } from '@/composables/useTouchDevice'
import { isCompletedComic, isInProgressComic, hasNewChapters } from '@/utils/is'

const HOVER_PREFETCH_DELAY_MS = 90

const props = withDefaults(
  defineProps<{
    comic: LibrarySummary
    /** 实时缓存进度（后台任务运行时更新），优先于 comic.cached_pages */
    cache?: { running: boolean; cached: number; total: number }
    /** 以图搜图匹配结果 */
    searchMatch?: { bestMatchPage: number; bestScore: number }
    /** 位于卷末归档抽屉内时隐藏冗余的「已读」状态角标 */
    hideCompletedStamp?: boolean
    /** 封面加载优先级（MWG optimize-image-priority：仅首屏前 2 张高优，首行 eager，其余 lazy） */
    priority?: 'high' | 'eager' | 'lazy'
  }>(),
  {
    priority: 'lazy',
  },
)

const emit = defineEmits<{
  favoriteToggled: [source: string, sourceId: string, favorite: boolean]
}>()

const { isCoverActive, setActiveCover } = useCoverTransition()
const { authenticated } = useAuth()
const isTouchDevice = useTouchDevice()

const isDeckActive = ref(false)
function loadDeck() {
  if (!isDeckActive.value) {
    isDeckActive.value = true
  }
}

let prefetched = false
let hoverPrefetchTimer: ReturnType<typeof setTimeout> | null = null

function clearHoverPrefetchTimer() {
  if (hoverPrefetchTimer !== null) {
    clearTimeout(hoverPrefetchTimer)
    hoverPrefetchTimer = null
  }
}

/** 预加载目标路由 chunk 与详情 API 数据（不触发 DOM 变更，避免触屏首击被 WebKit 吞掉 click） */
function prefetchRoute() {
  clearHoverPrefetchTimer()
  if (prefetched) return
  prefetched = true
  void import('@/views/ComicDetailView.vue').catch(() => {})
  void api.detail(props.comic.source, props.comic.source_id, { priority: 'low' }).catch(() => {})
}

/** 仅桌面鼠标悬停或非触屏键盘聚焦时加载 3 张叠牌封面；桌面端详情 API 预取经 90ms 悬停意图去抖，避免快速扫过书架触发请求风暴；触屏按下立即纯网络预取、不动 DOM */
function onPointerEnter(event: PointerEvent) {
  if (event.pointerType === 'mouse') {
    loadDeck()
    if (!prefetched && hoverPrefetchTimer === null) {
      hoverPrefetchTimer = setTimeout(prefetchRoute, HOVER_PREFETCH_DELAY_MS)
    }
    return
  }
  prefetchRoute()
}

function onPointerLeave() {
  clearHoverPrefetchTimer()
}

function onPointerDown() {
  prefetchRoute()
}

function onFocusIn() {
  if (!isTouchDevice.value) {
    loadDeck()
  }
  prefetchRoute()
}

onBeforeUnmount(clearHoverPrefetchTimer)

const route = computed(() => `/comic/${props.comic.source}/${props.comic.source_id}`)

const deckCovers = computed(() => props.comic.cover_paths.slice(1, 4))
const primaryTags = computed(() => props.comic.tags.slice(0, 3))

const liveCached = computed(() => props.cache?.cached ?? props.comic.cached_pages)
const liveTotal = computed(() => props.cache?.total || props.comic.page_count)
const liveRunning = computed(() => Boolean(props.cache?.running))
const isTargetCover = computed(() => isCoverActive(props.comic.source, props.comic.source_id))
const hasNew = computed(() => hasNewChapters(props.comic))
const isCompleted = computed(() => isCompletedComic(props.comic))
const isInProgress = computed(() => isInProgressComic(props.comic))

const coverFailed = ref(false)
function onCoverError() {
  if (!coverFailed.value) {
    coverFailed.value = true
  }
}
const effectiveCover = computed(() => {
  if (coverFailed.value) {
    return pageFileUrl(props.comic.source, props.comic.source_id, 1)
  }
  return props.comic.cover_paths[0] || pageFileUrl(props.comic.source, props.comic.source_id, 1)
})
</script>

<template>
  <article
    class="comic-card"
    :data-completed="isCompleted"
    @pointerenter="onPointerEnter"
    @pointerleave="onPointerLeave"
    @pointerdown="onPointerDown"
    @focusin="onFocusIn"
  >
    <RouterLink
      :to="route"
      class="card-link"
      @click="setActiveCover(comic.source, comic.source_id)"
    >
      <div class="cover-deck">
        <FavoriteButton
          :source="comic.source"
          :source-id="comic.source_id"
          :favorite="comic.favorite"
          :interactive="authenticated"
          @toggled="(value) => emit('favoriteToggled', comic.source, comic.source_id, value)"
        />

        <div
          v-for="(cover, index) in deckCovers"
          :key="cover"
          class="deck-leaf"
          :data-deck-index="index"
        >
          <img
            v-if="isDeckActive"
            class="deck-leaf-img"
            :src="cover"
            :srcset="coverSrcset(cover)"
            sizes="(max-width: 680px) 120px, 240px"
            width="240"
            height="332"
            alt=""
            loading="lazy"
            fetchpriority="low"
            decoding="async"
            aria-hidden="true"
          />
        </div>
        <div
          class="cover-front"
          :style="isTargetCover ? { viewTransitionName: 'comic-cover-active' } : undefined"
        >
          <img
            v-if="effectiveCover"
            class="cover-image"
            :src="effectiveCover"
            :srcset="coverFailed ? undefined : coverSrcset(effectiveCover)"
            sizes="(max-width: 680px) 120px, 240px"
            width="360"
            height="498"
            :alt="`${comic.title} 封面`"
            :loading="priority === 'lazy' ? 'lazy' : 'eager'"
            :fetchpriority="priority === 'high' ? 'high' : undefined"
            decoding="async"
            @error="onCoverError"
          />
          <div v-else class="cover-placeholder">
            <span>{{ comic.display_id }}</span>
          </div>
          <span
            v-if="hasNew"
            class="reading-stamp truncate is-new-chapter"
            :title="`追更有新话！上次翻至第 ${comic.last_page || 1} 页（全书已增至 ${comic.page_count} 页）`"
          >
            新话 · {{ comic.last_page || 1 }}P / {{ comic.page_count }}P
          </span>
          <span
            v-else-if="isCompleted && !hideCompletedStamp"
            class="reading-stamp truncate is-completed"
            title="全书已读"
          >
            已读
          </span>
          <span
            v-else-if="isInProgress"
            class="reading-stamp truncate is-reading"
            :title="`上次翻至第 ${comic.last_page} 页`"
          >
            {{ comic.last_page }}P / {{ comic.page_count }}P
          </span>
          <span class="id-stamp truncate" :title="comic.display_id">{{ comic.display_id }}</span>
          <RouterLink
            v-if="searchMatch"
            :to="`/comic/${comic.source}/${comic.source_id}/read/${searchMatch.bestMatchPage}`"
            class="match-stamp touch-target--y truncate"
            @click.stop
            :title="`第 ${searchMatch.bestMatchPage} 页匹配度 ${Math.round(searchMatch.bestScore * 100)}%，点击直接阅读`"
          >
            P.{{ searchMatch.bestMatchPage }} · {{ Math.round(searchMatch.bestScore * 100) }}%
          </RouterLink>
        </div>
      </div>

      <div class="card-body">
        <AppTextClamp
          as="h2"
          class="card-title"
          :lines="2"
          :text="comic.title"
          :delay="350"
          :disabled="isTouchDevice"
          tooltip-align="end"
          tooltip-side="top"
          tooltip-width="22rem"
        />
        <AppTextClamp
          as="p"
          class="card-meta"
          :lines="1"
          :text="`${comic.authors.join(' / ') || '佚名'} · ${comic.page_count}P`"
          :delay="350"
          :disabled="isTouchDevice"
          tooltip-align="end"
          tooltip-side="bottom"
          tooltip-width="24rem"
        />
        <div v-if="primaryTags.length" class="cluster card-tags">
          <AppChip v-for="tag in primaryTags" :key="tag">{{ tag }}</AppChip>
        </div>
        <div class="card-foot">
          <span v-if="comic.views" class="views">{{ comic.views }} 次观看</span>
          <CacheProgress
            class="card-progress"
            :cached="liveCached"
            :total="liveTotal"
            :running="liveRunning"
          />
        </div>
      </div>
    </RouterLink>
  </article>
</template>

<style scoped>
.comic-card {
  container-type: inline-size;
  contain: layout style;
  height: 100%;
  transition:
    opacity var(--duration-2) var(--ease-out),
    transform var(--duration-2) var(--ease-spring);
}

@starting-style {
  .comic-card {
    opacity: 0;
    transform: translateY(14px) scale(0.98);
  }
}

.card-link {
  --_focus-offset: 2px;
  display: flex;
  flex-direction: column;
  height: 100%;
  border-radius: var(--radius-3);
  background: --mix(var(--paper-0), 74%, var(--paper-1));
  border: 1px solid var(--line);
  box-shadow: var(--shadow-1);
  overflow: hidden;
  color: inherit;
  text-decoration: none;
  transition:
    translate var(--duration-2) var(--ease-out),
    box-shadow var(--duration-2) var(--ease-out),
    border-color var(--duration-2) var(--ease-out);
}

/* Hover Hysteresis Guard: 锚定至静止宿主容器 .comic-card，且仅响应键盘 focus-visible 与桌面 hover，杜绝触屏误触发悬停态 */
.comic-card:has(:focus-visible) .card-link {
  translate: 0 -0.35rem;
  border-color: var(--line-strong);
  box-shadow: var(--shadow-2);
}

.cover-deck {
  position: relative;
  width: 100%;
  aspect-ratio: 3 / 4.15;
  flex-shrink: 0;
}

.comic-card:has(:focus-visible) .cover-deck {
  perspective: 60rem;
}

.deck-leaf {
  position: absolute;
  inset: 7% 13% 0;
  border-radius: var(--radius-2);
  background-color: --mix(var(--paper-2), 88%, var(--ink-2));
  overflow: hidden;
  border: 1px solid --mix(var(--ink-0), 12%);
  transform-origin: center bottom;
  opacity: 0.65;
  transition:
    transform var(--duration-3) var(--ease-out),
    opacity var(--duration-2) var(--ease-out);
}

.deck-leaf-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center top;
  display: block;
}

.deck-leaf[data-deck-index='0'] {
  transform: translateY(-4px) scale(0.96);
}

.deck-leaf[data-deck-index='1'] {
  transform: translateY(-8px) scale(0.92);
}

.deck-leaf[data-deck-index='2'] {
  transform: translateY(0) scale(0.9);
  opacity: 0;
}

.comic-card:has(:focus-visible) .deck-leaf[data-deck-index='0'] {
  opacity: 0.85;
  transform: translateX(-14%) rotate(5deg) scale(0.96);
}

.comic-card:has(:focus-visible) .deck-leaf[data-deck-index='1'] {
  opacity: 0.85;
  transform: translateY(-6%) scale(0.96);
}

.comic-card:has(:focus-visible) .deck-leaf[data-deck-index='2'] {
  opacity: 0.85;
  transform: translateX(14%) rotate(-5deg) scale(0.96);
}

.cover-front {
  position: absolute;
  inset: 9% 10% 0;
  border-radius: var(--radius-2);
  overflow: hidden;
  border: 1px solid --mix(var(--ink-0), 14%);
  box-shadow: var(--shadow-2);
  transform-origin: center bottom;
  transition: transform var(--duration-3) var(--ease-out);
}

.comic-card:has(:focus-visible) .cover-front {
  transform: rotateX(-3deg) rotateY(4deg) translateY(-0.35rem);
}

@media (hover: hover) {
  .comic-card:hover .card-link {
    translate: 0 -0.35rem;
    border-color: var(--line-strong);
    box-shadow: var(--shadow-2);
  }

  .comic-card:hover .cover-deck {
    perspective: 60rem;
  }

  .comic-card:hover .deck-leaf[data-deck-index='0'] {
    opacity: 0.85;
    transform: translateX(-14%) rotate(5deg) scale(0.96);
  }

  .comic-card:hover .deck-leaf[data-deck-index='1'] {
    opacity: 0.85;
    transform: translateY(-6%) scale(0.96);
  }

  .comic-card:hover .deck-leaf[data-deck-index='2'] {
    opacity: 0.85;
    transform: translateX(14%) rotate(-5deg) scale(0.96);
  }

  .comic-card:hover .cover-front {
    transform: rotateX(-3deg) rotateY(4deg) translateY(-0.35rem);
  }
}

@media (prefers-reduced-motion: reduce) {
  .comic-card,
  .card-link,
  .deck-leaf,
  .cover-front {
    transition: none;
  }

  @starting-style {
    .comic-card {
      opacity: 1;
      transform: none;
    }
  }

  .comic-card:hover .card-link,
  .comic-card:has(:focus-visible) .card-link {
    translate: none;
  }

  .comic-card:hover .deck-leaf[data-deck-index='0'],
  .comic-card:has(:focus-visible) .deck-leaf[data-deck-index='0'] {
    opacity: 0.65;
    transform: translateY(-4px) scale(0.96);
  }

  .comic-card:hover .deck-leaf[data-deck-index='1'],
  .comic-card:has(:focus-visible) .deck-leaf[data-deck-index='1'] {
    opacity: 0.65;
    transform: translateY(-8px) scale(0.92);
  }

  .comic-card:hover .deck-leaf[data-deck-index='2'],
  .comic-card:has(:focus-visible) .deck-leaf[data-deck-index='2'] {
    opacity: 0;
    transform: translateY(0) scale(0.9);
  }

  .comic-card:hover .cover-front,
  .comic-card:has(:focus-visible) .cover-front {
    transform: none;
  }
}

.cover-image,
.cover-placeholder {
  width: 100%;
  height: 100%;
  display: block;
}

.cover-image {
  object-fit: cover;
}

.cover-placeholder {
  display: grid;
  place-items: center;
  background: linear-gradient(135deg, var(--paper-1), var(--paper-2)), --mix(var(--paper-2), 70%);
  color: var(--ink-0);
  font-family: var(--font-mono);
  position: relative;
}

.cover-placeholder::after {
  content: '';
  position: absolute;
  left: 50%;
  top: 0;
  bottom: 0;
  width: 3px;
  translate: -50% 0;
  background: --mix(var(--accent), 35%);
}

.id-stamp {
  position: absolute;
  right: var(--space-2);
  bottom: var(--space-2);
  max-width: calc(100% - var(--space-4));
  padding: var(--space-0-5) var(--space-2);
  background: var(--reader-scrim-strong);
  color: var(--reader-ink);
  border: 1px solid var(--reader-line-strong);
  border-radius: var(--radius-1);
  font-family: var(--font-mono);
  font-size: var(--text-caption);
  font-size-adjust: ch-width 0.48;
  letter-spacing: 0.08em;
  box-shadow: 0 1px 3px rgb(0 0 0 / 28%);
  z-index: var(--z-card-stamp);
}

.match-stamp,
.reading-stamp {
  position: absolute;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-0-5) var(--space-2);
  border-radius: var(--radius-1);
  font-size: var(--text-caption);
  font-size-adjust: ch-width 0.48;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
  box-shadow: var(--shadow-1);
}

.match-stamp {
  bottom: var(--space-2);
  left: var(--space-2);
  max-width: calc(50% - var(--space-3));
  background: var(--stamp-accent-bg);
  color: var(--accent-contrast);
  border: 1px solid var(--reader-line-strong);
  font-weight: 600;
  text-decoration: none;
  z-index: 6;
  transition: opacity var(--duration-1) var(--ease-out);
}

.match-stamp:hover {
  opacity: 0.88;
}

.card-body {
  display: flex;
  flex-direction: column;
  flex: 1;
  padding: var(--space-4);
}

.card-title {
  font-size: var(--text-md);
  min-height: 2.4em;
}

.card-meta {
  margin-top: var(--space-2);
  font-size: var(--text-xs);
  color: var(--ink-2);
}

.card-tags {
  margin-top: var(--space-3);
}

.card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-top: auto;
  padding-top: var(--space-4);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  color: var(--ink-2);
}

.card-progress {
  margin-left: auto;
}

@container (width <= 220px) {
  .card-foot {
    align-items: flex-start;
    flex-direction: column;
    gap: var(--space-1);
  }

  .card-progress {
    margin-left: 0;
  }
}

.reading-stamp {
  top: var(--space-2);
  right: var(--space-2);
  max-width: 65%;
  font-weight: 500;
  z-index: var(--z-card-stamp);
}

.reading-stamp.is-new-chapter {
  background: var(--stamp-accent-bg);
  color: var(--accent-contrast);
  border: 1px solid var(--reader-line-strong);
  font-weight: 600;
  box-shadow: 0 1px 4px --mix(var(--accent), 45%);
}

.reading-stamp.is-completed {
  background: --mix(var(--paper-0), 88%, var(--paper-1));
  color: var(--ink-1);
  border: 1px solid --mix(var(--line), 85%);
}

.reading-stamp.is-reading {
  background: var(--stamp-accent-bg);
  color: var(--accent-contrast);
  border: 1px solid var(--reader-line-strong);
}
</style>
