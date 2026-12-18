<script setup lang="ts">
import { useTemplateRef } from 'vue'
import LibraryHero from '@/components/library/LibraryHero.vue'
import TagFilterBar from '@/components/library/TagFilterBar.vue'
import ComicGrid from '@/components/library/ComicGrid.vue'
import ImageSearchChip from '@/components/library/ImageSearchChip.vue'
import SearchCommandChip from '@/components/library/SearchCommandChip.vue'
import SearchCommandMenu from '@/components/library/SearchCommandMenu.vue'
import SearchHistoryMenu from '@/components/library/SearchHistoryMenu.vue'
import AppDropdown, { type DropdownOption } from '@/components/AppDropdown.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import { defineLazyModal, MODAL_LOAD_ERROR_MESSAGE } from '@/composables/useLazyModal'
import { useLibraryPage } from '@/composables/useLibraryPage'
import { AVAILABLE_COMMANDS } from '@/composables/useSearchCommands'
import { useToast } from '@/composables/useToast'
import type { SortKey } from '@/types'

const { toast } = useToast()

const ImportPanel = defineLazyModal(
  () => import('@/components/ImportPanel.vue'),
  () => toast(MODAL_LOAD_ERROR_MESSAGE, 'error'),
)
const DialogueSearchPopover = defineLazyModal(
  () => import('@/components/library/DialogueSearchPopover.vue'),
  () => {
    closeDialogueSearch()
    toast(MODAL_LOAD_ERROR_MESSAGE, 'error')
  },
)

const sortOptions: DropdownOption<SortKey>[] = [
  { key: 'recent', label: '最近收录（未读优先）' },
  { key: 'title', label: '标题' },
  { key: 'pages', label: '页数' },
  { key: 'cached', label: '存档完整度' },
]

const searchContainerEl = useTemplateRef<HTMLElement>('searchContainerEl')
const searchInputEl = useTemplateRef<HTMLInputElement>('searchInputEl')

const {
  store,
  canWrite,
  isOnline,
  providers,
  activeSource,
  activeComicSource,
  shelfTitle,
  activeUnfoldCount,
  archiveOpen,
  archiveUnfoldCount,
  unifiedUnfoldCount,
  tagTrayExpanded,
  imageSearchPreviewUrl,
  isImageSearching,
  isImageSearchAvailable,
  isImageSearchChecking,
  handleImageDrop,
  clearImageSearch,
  cameraBtnTooltip,
  onCameraClick,
  onCopyShareLink,
  onClearAllFilters,
  onFavoriteToggled,
  openComic,
  search: searchQuery,
  activeTags,
  favoritesOnly,
  readingStatus,
  sortBy,
  totalBooks,
  totalPages,
  totalCachedPages,
  tagCounts,
  imageSearchMatchMap,
  filtered,
  searchInput,
  searchActiveCommand,
  searchPlaceholder,
  isCommandMenuOpen,
  commandMenuFocusedIndex,
  commandFilteredCommands,
  isDialogueOpen,
  dialogueResults,
  dialogueTotal,
  isDialogueSearching,
  dialogueError,
  dialogueQuery,
  dialogueFocusedIndex,
  historyFocusedIndex,
  searchHistory,
  isHistoryListboxShown,
  isComboboxExpanded,
  activeComboboxControls,
  activeComboboxActivedescendant,
  handleSelectCommand,
  handleClearCommand,
  closeDialogueSearch,
  handleSelectHistory,
  handleRemoveHistory,
  handleClearHistory,
  onSearchFocus,
  onSearchKeydown,
  navigateToResult,
} = useLibraryPage({
  searchContainerRef: searchContainerEl,
  searchInputRef: searchInputEl,
})
</script>

<template>
  <div class="library-view" @drop.prevent="handleImageDrop" @dragover.prevent>
    <LibraryHero
      :book-count="totalBooks"
      :cached-pages="totalCachedPages"
      :total-pages="totalPages"
      :active-source="activeSource"
      :can-write="canWrite && isOnline && !store.isOffline"
      :providers="providers"
    >
      <template #import v-if="canWrite && isOnline && !store.isOffline && activeSource">
        <ImportPanel :source="activeComicSource" @imported="openComic" />
      </template>
    </LibraryHero>

    <section class="shelf container" aria-labelledby="shelf-title">
      <div class="shelf-head">
        <div>
          <h2 id="shelf-title" :class="{ 'is-source-scoped': Boolean(activeSource) }">
            {{ shelfTitle }}
          </h2>
        </div>

        <div ref="searchContainerEl" class="search-container">
          <search class="search-field field">
            <AppIcon name="search" size="xs" aria-hidden="true" />
            <SearchCommandChip
              v-if="searchActiveCommand"
              :command="searchActiveCommand"
              :label="AVAILABLE_COMMANDS.find((c) => c.id === searchActiveCommand)?.label || ''"
              @clear="handleClearCommand"
            />
            <ImageSearchChip
              v-if="imageSearchPreviewUrl"
              :preview-url="imageSearchPreviewUrl"
              :is-searching="isImageSearching"
              @clear="clearImageSearch"
              class="search-lens-pill"
            />
            <input
              ref="searchInputEl"
              v-model="searchInput"
              type="search"
              role="combobox"
              aria-label="搜索书架藏书或输入 / 唤出快捷指令"
              aria-autocomplete="list"
              :aria-expanded="isComboboxExpanded"
              aria-haspopup="listbox"
              :aria-controls="activeComboboxControls"
              :aria-activedescendant="activeComboboxActivedescendant"
              :placeholder="searchPlaceholder"
              @focus="onSearchFocus"
              @click="onSearchFocus"
              @keydown="onSearchKeydown"
            />
            <AppButton
              class="camera-btn"
              shape="circle"
              variant="ghost"
              size="sm"
              icon="camera"
              :class="{
                'is-muted': !isImageSearchAvailable,
              }"
              :loading="isImageSearchChecking"
              :title="cameraBtnTooltip"
              :aria-label="cameraBtnTooltip"
              @click="onCameraClick"
            />
          </search>

          <!-- 快捷指令选单浮层 -->
          <SearchCommandMenu
            v-model:focused-index="commandMenuFocusedIndex"
            :open="isCommandMenuOpen"
            :commands="commandFilteredCommands"
            @select="handleSelectCommand"
          />

          <!-- 搜索历史选单浮层 -->
          <SearchHistoryMenu
            v-model:focused-index="historyFocusedIndex"
            :open="isHistoryListboxShown"
            :history="searchHistory"
            @select="handleSelectHistory"
            @remove="handleRemoveHistory"
            @clear="handleClearHistory"
          />

          <!-- 分镜台词检索浮层（专注台词模式呈现） -->
          <DialogueSearchPopover
            v-if="searchActiveCommand === 'dialogue'"
            v-model:focused-index="dialogueFocusedIndex"
            :open="isDialogueOpen"
            :results="dialogueResults"
            :total="dialogueTotal"
            :is-searching="isDialogueSearching"
            :error="dialogueError"
            :query="dialogueQuery"
            @select="navigateToResult"
            @close="closeDialogueSearch"
          />
        </div>

        <div class="sort-field">
          <span id="shelf-sort-label">排序</span>
          <AppDropdown
            v-model="sortBy"
            label="排序"
            align="end"
            aria-labelledby="shelf-sort-label"
            :options="sortOptions"
          />
        </div>
      </div>

      <TagFilterBar
        v-model:tray-expanded="tagTrayExpanded"
        v-model:active-tags="activeTags"
        v-model:reading-status="readingStatus"
        :favorites-only="favoritesOnly"
        :tag-counts="tagCounts"
        :filtered-count="filtered.length"
        @toggle-favorites="favoritesOnly = !favoritesOnly"
        @clear-all="onClearAllFilters"
        @copy-link="onCopyShareLink"
      />

      <p v-if="store.isOffline || !isOnline" class="offline-active-note" role="status">
        <span class="offline-active-note__badge">
          <AppIcon name="archive" size="xs" />
          <span>〔 纸室离线模式 〕</span>
        </span>
        <span>当前展示本地快照与离线藏书</span>
      </p>

      <p v-if="store.activeCachingCount" class="cache-active-note" role="status">
        <span class="cache-active-note__dot" aria-hidden="true" />
        后台正在存档 {{ store.activeCachingCount }} 本，进度会在卡片上实时更新
      </p>

      <ComicGrid
        v-model:active-count="activeUnfoldCount"
        v-model:archive-count="archiveUnfoldCount"
        v-model:unified-count="unifiedUnfoldCount"
        v-model:archive-open="archiveOpen"
        :loading="store.loading"
        :items="filtered"
        :has-any-items="totalBooks > 0 || store.items.length > 0"
        :live-cache="store.liveCache"
        :search-match-map="imageSearchMatchMap"
        :is-recent-sort="sortBy === 'recent' && !imageSearchPreviewUrl && !searchQuery.trim()"
        :has-more="store.hasMore"
        :loading-more="store.loadingMore"
        :total-count="store.total"
        @favorite-toggled="onFavoriteToggled"
        @load-more="store.loadMore()"
        @load-all="store.loadAll()"
      />
    </section>

    <footer class="site-foot container">
      <p>本工具只代理你主动输入的作品，仅用于学习与个人备份；请支持原作者，勿传播盗版内容。</p>
    </footer>
  </div>
</template>

<style scoped>
.library-view {
  position: relative;
  isolation: isolate;
  overflow-x: clip;
  padding-bottom: var(--space-10);
  min-height: 100dvh;
}

.shelf,
.site-foot {
  position: relative;
  z-index: var(--z-base);
}

.shelf {
  padding-top: if(media(width <= 680px): var(--space-3); else: var(--space-4));
}

.shelf-head {
  position: relative;
  z-index: var(--z-dropdown);
  display: grid;
  grid-template-columns: if(
    media(width <= 680px): 1fr; media(width <= 960px): 1fr auto; else: auto minmax(16rem, 26rem)
      auto;
  );
  gap: var(--space-4);
  align-items: end;
  padding-bottom: var(--space-4);
  border-bottom: 1px solid var(--line-strong);
}

.shelf-head h2 {
  font-size: var(--text-xl);
}

.shelf-head h2.is-source-scoped {
  font-size: var(--text-lg);
  color: var(--ink-1);
}

.search-container {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  z-index: var(--z-dropdown);
  grid-column: if(media(width <= 960px): 1 / -1; else: auto);
  grid-row: if(media(width <= 960px): 2; else: auto);
}

.search-field {
  min-height: 2.8rem;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding-right: var(--space-2);
}

.search-field input[type='search'] {
  flex: 1;
  min-width: 0;
}

.search-lens-pill {
  flex-shrink: 0;
}

.camera-btn {
  flex-shrink: 0;
  --_btn-fg: var(--ink-2);
}

.camera-btn.is-muted:not(.is-loading) {
  opacity: 0.55;
}

@media (hover: hover) {
  .camera-btn:hover:not(:disabled):not(.is-disabled) {
    --_btn-fg: var(--ink-0);
  }

  .camera-btn.is-muted:not(.is-loading):hover {
    opacity: 0.9;
  }
}

.sort-field {
  display: inline-flex;
  align-items: center;
  justify-content: if(media(width <= 680px): space-between; else: flex-start);
  gap: var(--space-2);
  font-size: var(--text-sm);
  color: var(--ink-2);
}

@media (width <= 680px) {
  .shelf-head h2 {
    font-size: var(--text-lg);
  }
}

.offline-active-note {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-4);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--accent-soft);
  border-radius: var(--radius-2);
  background: --mix(var(--paper-0), 85%, var(--accent-soft));
  color: var(--ink-1);
  font-size: var(--text-xs);
}

.offline-active-note__badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  color: var(--accent);
  font-weight: 600;
}

.cache-active-note {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-4);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: --mix(var(--paper-0), 72%, var(--paper-1));
  color: var(--ink-2);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}

.cache-active-note__dot {
  width: 0.45rem;
  height: 0.45rem;
  border-radius: var(--radius-pill);
  background: var(--accent);
  animation: if(
    media(prefers-reduced-motion: reduce): none; else: pulse-fade var(--duration-2) var(--ease-out)
      infinite;
  );
}

.site-foot {
  margin-top: var(--space-10);
  padding-top: var(--space-5);
  border-top: 1px solid var(--line);
  color: var(--ink-2);
  font-size: var(--text-xs);
  text-align: center;
}
</style>
