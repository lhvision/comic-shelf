<script setup lang="ts">
/**
 * @file ReaderFilmstrip.vue
 * @description 阅读器胶片预览轨组件（Filmstrip Scrubber / Reader Filmstrip）。
 *
 * 核心职责：
 * 1. 胶片卷轴抽屉（Filmstrip Drawer）：
 *    - 以半透明磨砂浮层（Overlay Scrim）覆盖在阅读器底边，主画卷视口 0 重排、0 颠簸；
 * 2. 章节专注轨与自适应跨度（Adaptive Scope）：
 *    - 单章节漫画一轨到底；多章节作品自动锁定当前话并提供跨话快速切换；
 * 3. 视窗注水与物理宽高比共享：
 *    - 实例化 useReaderHydration 并设定 bufferOverride 为 ±12，结合 O(log N) 二分收敛仅加载视窗邻近 WebP 缩略图；
 *    - 共享 useComicRatioPool 只读比例池供悬停画中画定盘，定尺寸胶片单元格未注水时由静默纸印骨架渲染；
 * 4. 组级光标框（Group-level Framing Cursor）：
 *    - 针对 1/2/4 页分屏，单页微缩独立平铺，通过朱砂金色高亮外框整体圈定当前分屏组；
 * 5. RTL 镜像流向（RTL Inverted Filmstrip Flow）：
 *    - 横向日漫模式下严格遵循 dir="rtl"，滑动方向与阅读流向 100% 吻合；
 * 6. 零胶水悬停画中画（ReaderHoverPreview 集成）：
 *    - 鼠标悬停单元格时防抖浮现单页画中画气泡。
 */

import { computed, useTemplateRef } from 'vue'
import { pageThumbUrl } from '@/api/client'
import type { OrderedGroup } from '@/composables/useReaderHydration'
import { useReaderFilmstripInteraction } from '@/composables/useReaderFilmstripInteraction'
import type { Chapter } from '@/types'
import type { ReaderMode } from '@/composables/useReaderSettings'
import AppButton from '@/components/AppButton.vue'
import ReaderHoverPreview from '@/components/reader/ReaderHoverPreview.vue'

const props = withDefaults(
  defineProps<{
    /** 抽屉展开状态 */
    open: boolean
    /** 漫画来源标识 */
    source: string
    /** 漫画编号标识 */
    sourceId: string
    /** 全局分屏分组列表 */
    orderedGroups: OrderedGroup[]
    /** 当前激活的分屏分组全局索引 */
    currentGroupIndex: number
    /** 当前全局页码 */
    currentPage: number
    /** 全书总页数 */
    total: number
    /** 阅读模式 */
    mode: ReaderMode
    /** 每屏页数 */
    pagesPerView: number
    /** 是否横向日漫右翻模式 */
    rtlHorizontal: boolean
    /** 漫画所有章节列表（多章节作品） */
    chapters?: Chapter[]
    /** 当前阅读的章节标识 */
    currentChapterId?: string | null
    /** 章节相对页码转换函数 */
    toLocalPage?: (p: number) => number
    /** 画页重装或分组变更后的缓存穿透版本标识 */
    pageCacheVersion?: string
  }>(),
  {
    chapters: () => [],
    currentChapterId: undefined,
    toLocalPage: undefined,
    pageCacheVersion: undefined,
  },
)

const emit = defineEmits<{
  selectGroup: [groupIndex: number]
  selectPage: [page: number]
  selectChapter: [chapterId: string]
  close: []
}>()

const comicKey = computed(() => `${props.source}/${props.sourceId}`)
const railEl = useTemplateRef<HTMLElement>('railEl')
const containerEl = useTemplateRef<HTMLElement>('containerEl')

// 1. 章节切片与作用域自适应
const currentChapter = computed<Chapter | null>(() => {
  if (!props.chapters || props.chapters.length === 0 || !props.currentChapterId) {
    return null
  }
  return props.chapters.find((c) => c.id === props.currentChapterId) ?? null
})

const currentChapterIndex = computed<number>(() => {
  if (!currentChapter.value || !props.chapters) return -1
  return props.chapters.findIndex((c) => c.id === currentChapter.value?.id)
})

const prevChapter = computed<Chapter | null>(() => {
  if (currentChapterIndex.value <= 0 || !props.chapters) return null
  return props.chapters[currentChapterIndex.value - 1] ?? null
})

const nextChapter = computed<Chapter | null>(() => {
  if (currentChapterIndex.value < 0 || !props.chapters) return null
  if (currentChapterIndex.value >= props.chapters.length - 1) return null
  return props.chapters[currentChapterIndex.value + 1] ?? null
})

/** 局限于当前章节或全本的分组切片（抽屉收起时短路返回空数组，避免后台重复过滤） */
const scopedGroups = computed<OrderedGroup[]>(() => {
  if (!props.open) return []
  const chap = currentChapter.value
  if (!chap) {
    return props.orderedGroups
  }
  const start = chap.start
  const end = chap.start + chap.page_count
  return props.orderedGroups.filter((g) => g.pages.some((p) => p >= start && p < end))
})

const scopedCurrentGroupIndex = computed<number>(() => {
  const groups = scopedGroups.value
  if (groups.length === 0) return 0
  const idx = groups.findIndex((g) => g.index === props.currentGroupIndex)
  if (idx >= 0) return idx
  if (props.currentGroupIndex >= props.orderedGroups.length) {
    // 位于卷末结尾卡片（End Card）时，锚定至最后一屏阅读组的视觉位置：
    // LTR 升序数组位于末尾，RTL 倒序数组位于索引 0
    return groups[0]!.index > groups[groups.length - 1]!.index ? 0 : groups.length - 1
  }
  return 0
})

const {
  hoverState,
  isGroupHydrated,
  getPageRatio,
  onPageImageReady,
  onRailScrollEnd,
  onRailWheel,
  onRailPointerDown,
  onRailPointerMove,
  onRailPointerUp,
  onContextMenu,
  onTileHover,
  onTileLeave,
  handleTileClick,
  handleThumbLoad,
} = useReaderFilmstripInteraction({
  scopedGroups,
  scopedCurrentGroupIndex,
  currentGroupIndex: () => props.currentGroupIndex,
  currentChapterId: () => props.currentChapterId,
  comicKey,
  open: () => props.open,
  pagesPerView: () => props.pagesPerView,
  rtlHorizontal: () => props.rtlHorizontal,
  getToLocalPage: () => props.toLocalPage,
  railEl,
  containerEl,
  onSelectGroup: (groupIndex) => emit('selectGroup', groupIndex),
  onSelectPage: (page) => emit('selectPage', page),
})

function onTileKeydown(event: KeyboardEvent, group: OrderedGroup, page: number) {
  if (event.repeat) return
  handleTileClick(group, page)
}
</script>

<template>
  <Transition name="filmstrip-fade">
    <div v-if="open" class="filmstrip-backdrop" aria-hidden="true" @click="emit('close')" />
  </Transition>

  <Transition name="filmstrip-drawer">
    <div
      v-if="open"
      ref="containerEl"
      class="reader-filmstrip reader-glass"
      :data-mode="mode"
      :data-pages="pagesPerView"
      role="region"
      aria-label="分卷缩略胶卷"
      @contextmenu="onContextMenu"
    >
      <!-- 画中画悬停气泡 -->
      <ReaderHoverPreview
        :show="hoverState.show"
        :page="hoverState.page"
        :source="source"
        :source-id="sourceId"
        :anchor-x="hoverState.anchorX"
        :ratio="getPageRatio(hoverState.page)"
        :to-local-page="toLocalPage"
        :group-tip="hoverState.groupTip"
        :cache-version="pageCacheVersion"
        @image-ready="(page, ratio) => onPageImageReady(page, ratio)"
      />

      <!-- 顶栏元信息与控制 -->
      <header class="filmstrip-header">
        <div class="filmstrip-meta">
          <span class="filmstrip-label">胶片画卷</span>
          <span v-if="currentChapter" class="filmstrip-chapter-title truncate">
            {{ currentChapter.title || `第 ${currentChapter.index + 1} 话` }}
          </span>
          <span class="filmstrip-counter">
            {{ toLocalPage ? toLocalPage(currentPage) : currentPage }} / {{ total }}
          </span>
        </div>

        <div class="filmstrip-actions">
          <AppButton
            v-if="prevChapter"
            theme="reader"
            variant="ghost"
            size="xs"
            icon="arrow-left"
            class="filmstrip-chap-btn"
            aria-label="上一话胶卷"
            @click="emit('selectChapter', prevChapter.id)"
          >
            上一话
          </AppButton>
          <AppButton
            v-if="nextChapter"
            theme="reader"
            variant="ghost"
            size="xs"
            icon="arrow-right"
            icon-position="right"
            class="filmstrip-chap-btn"
            aria-label="下一话胶卷"
            @click="emit('selectChapter', nextChapter.id)"
          >
            下一话
          </AppButton>
          <AppButton
            theme="reader"
            variant="ghost"
            size="sm"
            shape="circle"
            icon="close"
            class="filmstrip-close-btn"
            aria-label="收起胶片轨"
            @click="emit('close')"
          />
        </div>
      </header>

      <!-- 核心胶片横向滚动轨 -->
      <nav
        ref="railEl"
        class="filmstrip-rail scrollbar-thin"
        :dir="rtlHorizontal ? 'rtl' : 'ltr'"
        tabindex="0"
        aria-label="微缩胶片列表"
        @scrollend.passive="onRailScrollEnd"
        @wheel.prevent.stop="onRailWheel"
        @pointerdown="onRailPointerDown"
        @pointermove="onRailPointerMove"
        @pointerup="onRailPointerUp"
        @pointercancel="onRailPointerUp"
        @lostpointercapture="onRailPointerUp"
        @contextmenu="onContextMenu"
      >
        <section
          v-for="(group, gIdx) in scopedGroups"
          :key="group.index"
          v-memo="[
            group.index === currentGroupIndex,
            group.pages.includes(currentPage) ? currentPage : -1,
            isGroupHydrated(gIdx),
            source,
            sourceId,
            pageCacheVersion,
            toLocalPage,
            group.pages,
            group.pages.length,
          ]"
          class="filmstrip-group"
          :data-group-index="group.index"
          :data-group-pages="group.pages.length"
          :data-group-active="group.index === currentGroupIndex"
          :data-hydrated="isGroupHydrated(gIdx) ? 'true' : undefined"
          :class="{ 'group-active': group.index === currentGroupIndex }"
        >
          <article
            v-for="page in group.pages"
            :key="page"
            class="filmstrip-tile"
            :data-page="page"
            :data-page-active="page === currentPage"
            :data-hydrated="isGroupHydrated(gIdx) ? 'true' : undefined"
            role="button"
            tabindex="0"
            :aria-label="`第 ${toLocalPage ? toLocalPage(page) : page} 页`"
            :aria-current="page === currentPage ? 'page' : undefined"
            @mouseenter="onTileHover($event, page, group)"
            @mouseleave="onTileLeave"
            @click="handleTileClick(group, page)"
            @keydown.enter.prevent="onTileKeydown($event, group, page)"
            @keydown.space.prevent="onTileKeydown($event, group, page)"
          >
            <img
              v-if="isGroupHydrated(gIdx)"
              :src="pageThumbUrl(source, sourceId, page, pageCacheVersion)"
              :alt="`第 ${toLocalPage ? toLocalPage(page) : page} 页缩略图`"
              class="tile-thumb"
              draggable="false"
              loading="lazy"
              decoding="async"
              @load="handleThumbLoad(page, $event)"
            />

            <span class="tile-badge" aria-hidden="true">
              {{ toLocalPage ? toLocalPage(page) : page }}
            </span>
          </article>
        </section>
      </nav>
    </div>
  </Transition>
</template>

<style scoped>
.filmstrip-backdrop {
  position: fixed;
  inset: 0;
  z-index: calc(var(--z-dropdown, 35) - 1);
  background: var(--reader-scrim-soft);
  cursor: pointer;
}

.reader-filmstrip {
  --_glass-bg: var(--reader-scrim-strong);
  --_glass-blur: 18px;
  --tile-w: 3.25rem;
  --tile-h: 4.25rem;
  /* contain-intrinsic-* 对应 content-box，按各组实际页数 [data-group-pages] 精确计算，覆盖多页模式下的单页封面/尾页 */
  --group-intrinsic-w: var(--tile-w);
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: var(--z-dropdown, 35);
  display: flex;
  flex-direction: column;
  border: 0;
  border-top: 1px solid var(--reader-line-strong);
  box-shadow: 0 -12px 36px var(--reader-backdrop);
  user-select: none;
  touch-action: pan-x;
}

.filmstrip-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-1-5) max(var(--space-4), env(safe-area-inset-right)) var(--space-1)
    max(var(--space-4), env(safe-area-inset-left));
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--reader-ink);
  border-bottom: 1px solid var(--reader-line-soft);
}

.filmstrip-meta {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  flex: 1 1 auto;
}

.filmstrip-label {
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--reader-accent);
  white-space: nowrap;
  flex-shrink: 0;
}

.filmstrip-chapter-title {
  min-width: 0;
  max-width: 12.5rem;
  color: var(--reader-ink);
}

.filmstrip-counter {
  color: var(--reader-muted);
  white-space: nowrap;
  flex-shrink: 0;
}

.filmstrip-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  flex-shrink: 0;
}

/* 核心滚动轨：显式点击居中由 JS 控制 smooth，拖拽与滚轮保持零粘滞跟手 */
.filmstrip-rail {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) max(var(--space-4), env(safe-area-inset-right))
    max(var(--space-2), env(safe-area-inset-bottom)) max(var(--space-4), env(safe-area-inset-left));
  overflow-x: auto;
  overflow-y: hidden;
  --_scrollbar-thumb: var(--reader-line);
}

/* 分屏成组与组级光标框：屏外未注水组按实际页数启用 content-visibility: auto 跳过布局/绘制；
   当前活跃组、已注水视窗组及交互态保持 visible，确保首屏即时渲染且不裁切悬停阴影与焦点环 (PITFALLS #7) */
.filmstrip-group {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding: 2px;
  border-radius: var(--radius-1);
  border: 2px solid transparent;
  transition:
    border-color var(--duration-1) var(--ease-out),
    background-color var(--duration-1) var(--ease-out);
  flex-shrink: 0;
  content-visibility: auto;
  contain-intrinsic-inline-size: auto var(--group-intrinsic-w);
  contain-intrinsic-block-size: auto var(--tile-h);
}

.filmstrip-group[data-group-pages='1'] {
  --group-intrinsic-w: var(--tile-w);
}

.filmstrip-group[data-group-pages='2'] {
  --group-intrinsic-w: calc(var(--tile-w) * 2 + var(--space-1));
}

.filmstrip-group[data-group-pages='3'] {
  --group-intrinsic-w: calc(var(--tile-w) * 3 + var(--space-1) * 2);
}

.filmstrip-group[data-group-pages='4'] {
  --group-intrinsic-w: calc(var(--tile-w) * 4 + var(--space-1) * 3);
}

.filmstrip-group:is([data-group-active='true'], [data-hydrated='true'], :hover, :focus-within) {
  content-visibility: visible;
}

/* 组级光标：朱砂金色装订线框 */
.filmstrip-group.group-active {
  border-color: var(--accent);
  background-color: --mix(var(--accent), 12%);
}

/* 单张胶片单元 */
.filmstrip-tile {
  position: relative;
  width: var(--tile-w);
  height: var(--tile-h);
  border-radius: var(--radius-1);
  overflow: hidden;
  background: var(--reader-page-bg);
  box-shadow: 0 2px 6px var(--reader-scrim);
  border: none;
  cursor: pointer;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  transition:
    transform var(--duration-1) var(--ease-out),
    box-shadow var(--duration-1) var(--ease-out),
    outline-color var(--duration-1) var(--ease-out);
}

.filmstrip-tile:not([data-hydrated='true']) {
  background: linear-gradient(
    145deg,
    --mix(var(--reader-page-bg), 90%, var(--reader-ink)),
    var(--reader-page-bg)
  );
}

.filmstrip-tile:hover {
  transform: if(media(hover: hover): translateY(-2px); else: none);
  box-shadow: if(
    media(hover: hover): 0 4px 12px var(--reader-scrim-strong); else: 0 2px 6px var(--reader-scrim)
  );
}

.filmstrip-tile[data-page-active='true'] {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.filmstrip-tile:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tile-thumb {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.tile-badge {
  position: absolute;
  right: 2px;
  bottom: 2px;
  padding: 0 3px;
  border-radius: var(--radius-1);
  background: var(--reader-scrim-strong);
  color: var(--reader-ink);
  font-family: var(--font-mono);
  font-size: var(--text-caption);
  line-height: 1.2;
}

.filmstrip-tile[data-page-active='true'] .tile-badge {
  background: var(--accent);
  color: var(--accent-contrast);
  font-weight: 600;
}

/* 抽屉平滑推展与收起动画 */
.filmstrip-drawer-enter-active,
.filmstrip-drawer-leave-active {
  transition:
    translate var(--duration-2) var(--ease-out),
    opacity var(--duration-2) var(--ease-out);
}

.filmstrip-drawer-enter-from,
.filmstrip-drawer-leave-to {
  translate: 0 100%;
  opacity: 0;
}

@media (width <= 680px) {
  .filmstrip-header {
    padding-inline: max(var(--space-3), env(safe-area-inset-left))
      max(var(--space-3), env(safe-area-inset-right));
  }

  .filmstrip-label {
    display: none;
  }

  .filmstrip-meta {
    gap: var(--space-1-5);
  }

  .filmstrip-chapter-title {
    max-width: none;
  }

  .filmstrip-actions {
    gap: var(--space-1);
  }

  .reader-filmstrip {
    --tile-w: 2.75rem;
    --tile-h: 3.625rem;
  }

  /* 视觉上保持紧凑单行；粗指针 44×44px 触控热区由 AppButton 内置 .touch-target / .touch-target--y 承担 */
  .filmstrip-chap-btn {
    padding-inline: var(--space-1-5);
    gap: var(--space-0-5);
  }

  .filmstrip-close-btn {
    --btn-size: 1.875rem;
    margin-inline-start: var(--space-1);
  }
}

.filmstrip-fade-enter-active,
.filmstrip-fade-leave-active {
  transition: opacity var(--duration-2) var(--ease-out);
}

.filmstrip-fade-enter-from,
.filmstrip-fade-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .filmstrip-fade-enter-active,
  .filmstrip-fade-leave-active {
    transition: none;
  }

  .filmstrip-drawer-enter-active,
  .filmstrip-drawer-leave-active {
    transition: opacity var(--duration-1) linear;
  }
  .filmstrip-drawer-enter-from,
  .filmstrip-drawer-leave-to {
    translate: 0 0;
  }
}
</style>
