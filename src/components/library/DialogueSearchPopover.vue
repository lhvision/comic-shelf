<script setup lang="ts">
/**
 * @file DialogueSearchPopover.vue
 * @description 书架搜索栏台词全文检索联想面板。
 *
 * 核心特性：
 * 1. Product 模式典藏纸本质感，实体纸面背景与柔和墨影，严禁紫蓝渐变与毛玻璃；
 * 2. 纯声明式解析分镜台词高亮片段，零 v-html，杜绝 XSS 注入风险；
 * 3. 严格符合 WAI-ARIA Combobox / Listbox 无障碍标准契约；
 * 4. 键盘焦点自动同步视口滚动跟随（scrollIntoView），杜绝视口盲航；
 * 5. 封面自适应防崩退化与典藏朱砂金墨分镜导引指示；
 * 6. 一行一页：后端已把同页多个命中气泡聚合成一条，行间展示的是该页最高分的代表句，
 *    同页命中超过一处时在微信息行标注「N 处命中」，单命中不重复宣告。
 */

import { nextTick, ref, useTemplateRef, watch } from 'vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import { MAX_HIGHLIGHT_BOXES } from '@/composables/useReaderBubble'
import type { DialogueSearchItem } from '@/types'
import { coverFileUrl } from '@/api/client'
import { MIN_DIALOGUE_QUERY_LENGTH } from '@/api/modules/search'
import { getSourceShortName } from '@/utils/source'
import { prefersReducedMotion } from '@/utils/is'

const MAX_CACHED_SNIPPETS = 500

/** 键盘高亮的结果行下标，-1 表示无高亮；与宿主输入框的 aria-activedescendant 同源 */
const focusedIndex = defineModel<number>('focusedIndex', { default: -1 })

const props = withDefaults(
  defineProps<{
    /** 是否展开浮层 */
    open: boolean
    /** 页级命中结果：一条即一页，行内展示该页代表气泡的台词 */
    results: DialogueSearchItem[]
    /**
     * 头部「命中 N 页」里的 N：本次返回的页数，恒等于 `results.length`。
     * 后端不做全库计数，结果被 limit 截断时小于真实命中页数
     */
    total: number
    /** 是否正在检索；为真时列表让位给加载态 */
    isSearching: boolean
    /** 检索失败文案，空串表示无错 */
    error?: string
    /** 当前检索词，决定短词提示与空状态文案 */
    query: string
  }>(),
  {
    error: '',
  },
)

const emit = defineEmits<{
  /** 选中一页命中结果，由宿主负责直达阅读器 */
  select: [item: DialogueSearchItem]
  /** 用户点了关闭按钮 */
  close: []
}>()

const listContainerRef = useTemplateRef<HTMLElement>('listContainerRef')
const failedCovers = ref<Record<string, boolean>>({})

function onCoverError(key: string) {
  failedCovers.value[key] = true
}

function getItemCoverUrl(item: DialogueSearchItem): string {
  if (item.cover) return item.cover
  return coverFileUrl(item.source, item.source_id, 0)
}

/**
 * 监听键盘导航索引变化，驱动列表视口平滑对齐跟随
 */
watch(focusedIndex, async (idx) => {
  if (idx === undefined || idx < 0) return
  await nextTick()
  // ref 必须在 nextTick 之后再取：回车选中会先 close() 卸载 v-if 块，
  // 在 await 之前判空挡不住随后到来的 null
  const list = listContainerRef.value
  if (!list) return
  const items = list.querySelectorAll('.result-item')
  const activeEl = items[idx] as HTMLElement | undefined
  if (activeEl) {
    activeEl.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    })
  }
})

const snippetTokensCache = new Map<string, Array<{ text: string; isMark: boolean }>>()

/**
 * 安全解析台词高亮片段，将 `<mark>` 标签转换为安全的结构化 Token 数组（带有限容量缓存加速）
 */
function parseSnippetTokens(raw: string): Array<{ text: string; isMark: boolean }> {
  if (!raw) return []
  const cached = snippetTokensCache.get(raw)
  if (cached) return cached

  const tokens: Array<{ text: string; isMark: boolean }> = []
  const regex = /<mark>(.*?)<\/mark>/gi
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = regex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({
        text: raw.slice(lastIndex, match.index),
        isMark: false,
      })
    }
    tokens.push({
      text: match[1] ?? '',
      isMark: true,
    })
    lastIndex = regex.lastIndex
  }

  if (lastIndex < raw.length) {
    tokens.push({
      text: raw.slice(lastIndex),
      isMark: false,
    })
  }

  if (snippetTokensCache.size >= MAX_CACHED_SNIPPETS) {
    snippetTokensCache.clear()
  }
  snippetTokensCache.set(raw, tokens)
  return tokens
}

function getSourceLabel(source: string): string {
  return getSourceShortName(source)
}

function onSelect(item: DialogueSearchItem) {
  emit('select', item)
}

/**
 * 同页多命中的预期管理：报出的两个数必须都对得上画面。
 * 用「至少」是因为 `bubble_count` 是候选池（fetch_limit 行）内的计数，
 * 极端高频页会少报；行内保持简洁，保留口径只在这里说
 */
function hitCountTitle(item: DialogueSearchItem): string {
  const total = item.bubble_count ?? 1
  // 描出几处只能数带坐标的框：bubble_count 把没有坐标的命中气泡也算了进去
  const drawn = Math.min(1 + item.other_boxes.length, MAX_HIGHLIGHT_BOXES)
  return drawn >= total
    ? `这一页至少命中 ${total} 处，进入阅读器全部描出`
    : `这一页至少命中 ${total} 处，阅读器只描出最相关的 ${drawn} 处`
}

function onMouseEnterItem(index: number) {
  focusedIndex.value = index
}
</script>

<template>
  <Transition name="fade-slide">
    <div v-if="open" class="dialogue-popover search-popover flex flex-col">
      <!-- 头部：命中状态与快捷提示 -->
      <div class="search-popover-head">
        <div class="flex items-center gap-1.5 text-xs font-semibold text-ink-1">
          <AppIcon name="search" size="xs" class="text-accent" />
          <span>分镜台词检索</span>
          <span
            v-if="results.length > 0"
            class="head-badge text-caption font-mono px-1.5 text-accent rounded-1"
          >
            命中 {{ total }} 页
          </span>
        </div>
        <AppButton
          variant="text"
          size="xs"
          icon="close"
          icon-position="right"
          class="head-close-btn"
          aria-label="关闭台词搜索面板"
          title="关闭 (Esc)"
          @click="emit('close')"
        >
          <kbd class="kbd-hint">Esc</kbd>
        </AppButton>
      </div>

      <!-- 顶层轻量进度指示条：已有结果时在后台静默刷新，不销毁列表防闪烁 -->
      <div
        v-if="isSearching && results.length > 0"
        class="head-loading-bar relative w-full h-0.5 overflow-hidden shrink-0"
      />

      <!-- 加载中微状态：仅在尚无结果时占位呈现 -->
      <div
        v-if="isSearching && results.length === 0"
        class="popover-loading py-fluid-5 px-3 text-center text-ink-2 text-xs flex flex-col items-center gap-2"
      >
        <div class="loading-bar relative w-1/2 h-0.5 overflow-hidden rounded-full" />
        <span class="loading-text">正在翻寻分镜对白与台词…</span>
      </div>

      <!-- 检索异常提示 -->
      <div v-else-if="error" class="flex items-center gap-2 py-4 px-3 text-danger text-xs">
        <AppIcon name="info" size="xs" class="shrink-0" />
        <span>{{ error }}</span>
      </div>

      <!-- 命中的对白列表：listbox 只包 option，头部、状态与说明节点都在它外面 -->
      <div
        v-else-if="results.length > 0"
        id="dialogue-search-listbox"
        ref="listContainerRef"
        class="results-list scrollbar-thin overflow-y-auto overscroll-contain p-1 flex flex-col gap-1 outline-none"
        :class="{ 'is-refreshing': isSearching }"
        role="listbox"
        aria-label="分镜台词搜索结果"
        tabindex="-1"
      >
        <div
          v-for="(item, idx) in results"
          :id="`dialogue-opt-${idx}`"
          :key="`${item.source}-${item.source_id}-${item.page_index}`"
          class="result-item flex items-center gap-2.5 py-2 px-2.5 rounded-1 border border-transparent bg-transparent cursor-pointer"
          :class="{ 'is-focused': focusedIndex === idx }"
          role="option"
          :aria-selected="focusedIndex === idx"
          :aria-describedby="(item.bubble_count ?? 1) > 1 ? 'dialogue-hit-note' : undefined"
          @click="onSelect(item)"
          @mouseenter="onMouseEnterItem(idx)"
        >
          <!-- 漫画封面缩略图 -->
          <div
            class="w-10 h-13.5 shrink-0 rounded-1 overflow-hidden border border-line bg-paper-2 flex items-center justify-center"
          >
            <img
              v-if="!failedCovers[`${item.source}-${item.source_id}`]"
              :src="getItemCoverUrl(item)"
              :alt="item.title"
              class="w-full h-full object-cover block"
              loading="lazy"
              @error="onCoverError(`${item.source}-${item.source_id}`)"
            />
            <div v-else class="text-ink-2">
              <AppIcon name="book-open" size="xs" />
            </div>
          </div>

          <!-- 对白详情区 -->
          <div class="flex-1 min-w-0 flex flex-col gap-1">
            <div class="flex items-center gap-1.5 text-xs">
              <span
                class="source-badge text-caption font-semibold py-px px-1 rounded-1 bg-paper-2 text-ink-1 shrink-0"
              >
                {{ getSourceLabel(item.source) }}
              </span>
              <span
                class="comic-title font-semibold text-ink-0 flex-1 min-w-0 truncate"
                :title="item.title"
              >
                {{ item.title }}
              </span>
              <span
                class="page-tag font-mono text-caption text-accent py-px px-1 rounded-1 font-semibold shrink-0"
              >
                P.{{ item.page_index }}
              </span>
            </div>

            <!-- 台词气泡文本片段（朱砂高亮，两行截断） -->
            <div
              class="bg-paper-0 border border-line rounded-1 py-1 px-2 text-xs leading-body text-ink-0 wrap-anywhere line-clamp-2"
            >
              <template
                v-for="(token, tIdx) in parseSnippetTokens(item.snippet || item.text)"
                :key="tIdx"
              >
                <mark
                  v-if="token.isMark"
                  class="dialogue-mark text-accent-strong font-semibold px-0.5"
                >
                  {{ token.text }}
                </mark>
                <span v-else>{{ token.text }}</span>
              </template>
            </div>

            <!-- 分镜微信息：单命中不重复宣告，只有同页多处命中才占这一行 -->
            <div
              v-if="(item.bubble_count ?? 1) > 1 || (item.authors && item.authors.length > 0)"
              class="item-meta flex items-center gap-2 text-caption text-ink-2 font-mono"
            >
              <!-- 命中数是本行唯一的新增信号，提到朱砂色；不加底色，避免与 .page-tag 抢层级 -->
              <span
                v-if="(item.bubble_count ?? 1) > 1"
                class="meta-item text-accent-strong font-semibold"
                :title="hitCountTitle(item)"
              >
                {{ item.bubble_count }} 处命中
              </span>
              <span v-if="item.authors && item.authors.length > 0" class="meta-item author">
                {{ item.authors.slice(0, 2).join(' / ') }}
              </span>
            </div>
          </div>

          <!-- 直达动作图标 -->
          <div class="item-action shrink-0 text-ink-2 opacity-60" aria-hidden="true">
            <AppIcon name="arrow-right" size="xs" />
          </div>
        </div>
      </div>

      <!-- 短词提示状态（少于 2 字） -->
      <div
        v-else-if="query.trim().length < MIN_DIALOGUE_QUERY_LENGTH"
        class="popover-empty flex items-center gap-3 py-4 px-3 text-ink-2"
      >
        <AppIcon name="info" size="sm" class="text-ink-2 shrink-0" />
        <div class="flex flex-col gap-1">
          <p class="empty-title text-xs font-medium text-ink-1 m-0">
            请输入至少 {{ MIN_DIALOGUE_QUERY_LENGTH }} 个字以检索台词
          </p>
          <p class="text-caption text-ink-2 m-0">分镜台词倒排索引加速检索，支持简繁中文互通</p>
        </div>
      </div>

      <!-- 搜索空状态 -->
      <div v-else class="popover-empty flex items-center gap-3 py-4 px-3 text-ink-2">
        <AppIcon name="info" size="sm" class="text-ink-2 shrink-0" />
        <div class="flex flex-col gap-1">
          <p class="empty-title text-xs font-medium text-ink-1 m-0">
            未在已索引分镜中找到包含「{{ query }}」的台词
          </p>
          <p class="text-caption text-ink-2 m-0">
            支持简繁中文双向互通；仅索引已提取分镜气泡的典藏藏书
          </p>
        </div>
      </div>

      <!-- 底部提示栏 -->
      <p v-if="results.length > 0" id="dialogue-hit-note" class="visually-hidden">
        一行代表一页。标注「N
        处命中」表示这一页有多句台词命中；进入阅读器后，相关度最高的那一句呼吸高亮，
        其余命中气泡最多再描出 {{ MAX_HIGHLIGHT_BOXES - 1 }} 处。
      </p>
      <div class="py-1.5 px-3 bg-paper-1 border-t border-line text-caption text-ink-2">
        <span>上下键选择 · 回车直达画页 · 阅读器描出该页命中气泡</span>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.dialogue-popover {
  --_popover-max-w: if(media(width <= 680px): 100%; else: 36rem);
  --_popover-z: var(--z-popover);
  --_fade-duration: var(--duration-2);
}

.head-badge {
  background: --mix(var(--accent), 14%);
}

/* 顶部与空列表加载进度指示条 */
.head-loading-bar,
.loading-bar {
  background: --mix(var(--accent), 25%);
}

.head-loading-bar::after,
.loading-bar::after {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 40%;
  background: var(--accent);
  animation: bar-pulse 1.2s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}

@keyframes bar-pulse {
  0% {
    translate: -100% 0;
  }
  100% {
    translate: 250% 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .head-loading-bar::after,
  .loading-bar::after {
    animation: none;
  }
}

/* 结果列表与后台刷新态 */
.results-list {
  max-height: if(media(width <= 680px): min(16rem, 38dvh); else: min(24rem, 55dvh));
  scrollbar-gutter: stable;
}

.results-list.is-refreshing {
  opacity: 0.72;
  transition: opacity var(--duration-1) var(--ease-out);
}

.result-item {
  transition:
    background-color var(--duration-1) var(--ease-out),
    border-color var(--duration-1) var(--ease-out),
    box-shadow var(--duration-1) var(--ease-out);
}

.result-item:hover,
.result-item.is-focused {
  background-color: var(--paper-1);
  border-color: var(--line-strong);
  box-shadow: inset 2px 0 0 var(--accent);
}

.page-tag {
  background: --mix(var(--accent), 10%);
}

.dialogue-mark {
  background: --mix(var(--accent), 22%);
  border-radius: 2px;
}

.item-action {
  transition:
    transform var(--duration-2) var(--ease-out),
    opacity var(--duration-2) var(--ease-out),
    color var(--duration-2) var(--ease-out);
}

.result-item:hover .item-action,
.result-item.is-focused .item-action {
  opacity: 1;
  color: var(--accent);
  transform: translateX(2px);
}
</style>
