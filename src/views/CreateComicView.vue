<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { useLocalWorkshop } from '@/composables/useLocalWorkshop'
import { useHierarchicalNavigation } from '@/composables/useHierarchicalNavigation'
import TagManager from '@/components/form/TagManager.vue'
import CoverIndicesPicker from '@/components/form/CoverIndicesPicker.vue'
import SegmentedTabs from '@/components/SegmentedTabs.vue'
import FileStagingDropZone from '@/components/form/FileStagingDropZone.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import AppProgressBar from '@/components/AppProgressBar.vue'

const { goUpFromCreate } = useHierarchicalNavigation()

const dropAreaEl = useTemplateRef<HTMLElement>('dropAreaEl')

const {
  mode,
  modeTabs,
  isMulti,
  slugId,
  title,
  works,
  authors,
  actors,
  uploader,
  description,
  tags,
  serverPath,
  coverIndices,
  coverMaxPage,
  submitting,
  activeChapterIdx,
  chapters,
  currentChapterFiles,
  isOverDropZone,
  openFileDialog,
  addChapter,
  removeChapter,
  clearCurrentStaged,
  totalStagedFilesCount,
  isUploading,
  progress,
  completedCount,
  totalCount,
  submit,
  isInspectingPdf,
  stagedPdfMeta,
  inspectServerPdf,
  clearStagedPdf,
  chapterRanges,
} = useLocalWorkshop({ dropAreaRef: dropAreaEl })

function onBreakdownKeydown(event: KeyboardEvent, idx: number) {
  if (event.repeat) return
  activeChapterIdx.value = idx
}
</script>

<template>
  <div class="create-view container grid gap-fluid-6 pt-fluid-6 pb-fluid-10">
    <header
      class="create-head surface flex items-center gap-4 px-fluid-5 py-4 max-sm:flex-col max-sm:items-start max-sm:gap-2"
    >
      <AppButton
        class="back-btn"
        shape="circle"
        variant="ghost"
        size="md"
        icon="arrow-left"
        aria-label="返回书库"
        title="返回书库"
        @click="goUpFromCreate"
      />
      <div>
        <h1 class="text-xl">收录自建图集与本地拆帧</h1>
      </div>
    </header>

    <div class="create-grid">
      <!-- Left Column: Staging / Upload zone -->
      <section class="surface grid gap-4 p-fluid-5 max-sm:p-4" aria-labelledby="staging-title">
        <div class="flex-between flex-wrap gap-2">
          <h2 id="staging-title" class="text-md font-display">① 画面与章节编排</h2>
          <SegmentedTabs v-model="mode" :items="modeTabs" size="sm" />
        </div>

        <!-- PDF Inspection Progress -->
        <div
          v-if="isInspectingPdf"
          class="flex items-center gap-3 px-4 py-3 border border-accent rounded-2 bg-paper-1 text-accent-strong"
        >
          <AppIcon name="book-open" size="md" />
          <div class="grid gap-0.5 text-xs text-ink-1">
            <strong class="text-sm text-ink-0">正在无损抽取并智能切分 PDF 章节...</strong>
            <span>基于双轨探测（PDF 电子大纲 + 本地轻量 OCR 扉页识别），预计数秒完成</span>
          </div>
        </div>

        <!-- PDF Staged Banner -->
        <div v-else-if="stagedPdfMeta" class="flex-between gap-3 px-4 py-3 paper-card">
          <div class="flex items-center gap-3">
            <span
              class="inline-flex items-center gap-1 px-2 py-1 rounded-1 bg-accent text-accent-contrast text-caption font-semibold tracking-[0.04em]"
              >PDF 就绪</span
            >
            <div class="grid gap-0.5">
              <strong class="text-sm text-ink-0">{{ stagedPdfMeta.title }}</strong>
              <span class="text-xs text-ink-2">
                共 {{ stagedPdfMeta.total_pages }} 页 · 已智能切分 {{ chapters.length }} 话 （{{
                  stagedPdfMeta.detection_track === 'toc'
                    ? '电子书签'
                    : stagedPdfMeta.detection_track === 'ocr'
                      ? 'OCR扉页探测'
                      : '单卷平铺'
                }}）
              </span>
            </div>
          </div>
          <AppButton
            variant="ghost"
            size="xs"
            icon="close"
            title="清除重置 PDF 暂存"
            aria-label="清除重置 PDF 暂存"
            @click="clearStagedPdf"
          >
            重置
          </AppButton>
        </div>

        <div v-if="mode === 'upload'" class="grid gap-3">
          <label
            class="multi-toggle inline-flex items-center gap-2 text-xs leading-none text-ink-1 cursor-pointer"
          >
            <input v-model="isMulti" type="checkbox" />
            <span>开启多章节（分话合集）</span>
          </label>

          <!-- Multi-chapter tabs -->
          <div
            v-if="isMulti"
            class="chapter-tabs-bar flex flex-wrap items-center gap-2 p-2 border border-line rounded-2"
          >
            <div class="flex flex-wrap gap-1.5">
              <div
                v-for="(ch, idx) in chapters"
                :key="ch.id"
                class="chapter-tab inline-flex items-center gap-1 px-1 py-badge-y rounded-1 text-xs cursor-pointer"
                :class="{ 'is-active': activeChapterIdx === idx }"
                @click="activeChapterIdx = idx"
              >
                <input
                  v-model="ch.title"
                  class="border-0 bg-transparent w-22 text-xs text-ink-0 focus:outline-1 focus:outline-accent"
                  type="text"
                  @click.stop
                />
                <span class="font-mono text-caption text-ink-2">{{ ch.files.length }}P</span>
                <AppButton
                  v-if="chapters.length > 1"
                  class="chap-del-btn"
                  shape="circle"
                  variant="text"
                  size="xs"
                  icon="close"
                  title="删除本话"
                  aria-label="删除本话"
                  @click.stop="removeChapter(idx)"
                />
              </div>
            </div>
            <AppButton variant="ghost" size="xs" icon="plus" @click="addChapter">
              新增话
            </AppButton>
          </div>

          <!-- PDF Chapter Breakdown Panel (when PDF is staged) -->
          <div v-if="stagedPdfMeta" class="grid gap-3 p-4 paper-card">
            <div class="flex items-center gap-2 text-ink-0">
              <AppIcon name="book-open" size="sm" />
              <h3 class="text-sm font-display">
                PDF 画卷切分清单（{{ chapters.length }} 话 · {{ totalStagedFilesCount }} 页）
              </h3>
            </div>
            <div class="grid gap-1.5 max-h-70 overflow-y-auto overscroll-contain pr-1">
              <div
                v-for="(ch, idx) in chapters"
                :key="ch.id"
                class="pdf-breakdown-item flex items-center gap-2.5 px-3 py-2 rounded-2 bg-paper-0 cursor-pointer"
                :class="{ 'is-active': activeChapterIdx === idx }"
                role="button"
                tabindex="0"
                @click="activeChapterIdx = idx"
                @keydown.enter.self.prevent="onBreakdownKeydown($event, idx)"
                @keydown.space.self.prevent="onBreakdownKeydown($event, idx)"
              >
                <span class="font-mono text-xs text-ink-2 min-w-6">#{{ idx + 1 }}</span>
                <input
                  v-model="ch.title"
                  class="pdf-item-title-input flex-1 min-w-0 px-2 py-1 rounded-1 text-xs text-ink-0"
                  type="text"
                  placeholder="章节标题"
                  @click.stop
                />
                <span class="font-mono text-xs text-ink-1 whitespace-nowrap">
                  P{{ chapterRanges[idx]?.start }} ~ P{{ chapterRanges[idx]?.end }}
                  <small class="text-ink-2 ml-1">({{ chapterRanges[idx]?.count }}P)</small>
                </span>
                <AppButton
                  v-if="chapters.length > 1"
                  shape="circle"
                  variant="ghost"
                  size="xs"
                  icon="close"
                  title="合并至上一章节"
                  aria-label="合并至上一章节"
                  @click.stop="removeChapter(idx)"
                />
              </div>
            </div>
            <p class="flex items-start gap-1.5 text-xs text-ink-2 leading-normal mt-1">
              <AppIcon name="info" size="xs" />
              <span
                >画卷已在本地完成无损解包。如需调整，可直接修改各话标题或点击删除图标与相邻话次合并。</span
              >
            </p>
          </div>

          <!-- Staging Drop Zone (when NOT staged PDF) -->
          <div v-else ref="dropAreaEl">
            <FileStagingDropZone
              v-model:mode="mode"
              v-model:files="currentChapterFiles"
              v-model:server-path="serverPath"
              :show-tabs="false"
              :is-over-drop-zone="isOverDropZone"
              :open-file-dialog="openFileDialog"
              :disabled="submitting"
              :prompt="
                isMulti
                  ? `点击或拖入图片至【${chapters[activeChapterIdx]?.title}】`
                  : '点击或批量拖入图片至此'
              "
              @clear="clearCurrentStaged"
            >
              <template #summary>
                <div class="flex-between px-3 py-2 rounded-1 bg-paper-1 text-xs">
                  <span>
                    已暂存：<strong>{{ totalStagedFilesCount }}</strong> 张画面
                    <template v-if="isMulti">（共 {{ chapters.length }} 话）</template>
                  </span>
                  <AppButton
                    v-if="totalStagedFilesCount > 0"
                    variant="ghost"
                    size="sm"
                    type="button"
                    @click="clearCurrentStaged"
                  >
                    清空当前
                  </AppButton>
                </div>
              </template>
            </FileStagingDropZone>
          </div>

          <!-- Upload Progress -->
          <div v-if="isUploading" class="upload-progress-card">
            <div class="progress-info">
              <span>正在分批推送到书库…</span>
              <span>{{ completedCount }} / {{ totalCount }} 页（{{ progress }}%）</span>
            </div>
            <AppProgressBar
              :value="progress"
              :max="100"
              variant="track"
              color="accent"
              animated
              label="画页推送进度"
            />
          </div>
        </div>

        <div v-else class="grid gap-4">
          <div
            v-if="serverPath.trim().toLowerCase().endsWith('.pdf')"
            class="flex justify-start mb-2"
          >
            <AppButton
              variant="secondary"
              size="sm"
              icon="book-open"
              :loading="isInspectingPdf"
              @click="inspectServerPdf"
            >
              预先分析并切分 PDF 章节
            </AppButton>
          </div>

          <FileStagingDropZone
            v-model:mode="mode"
            v-model:server-path="serverPath"
            :show-tabs="false"
            :disabled="submitting"
            path-label="服务器本地路径（目录或单文件 PDF）*"
            path-placeholder="如：/storage/comics/manga.pdf 或 /app/data/comics/vol1"
          >
            <template #path-guide>
              <div class="path-guide paper-card px-4 py-3 text-xs text-ink-1 leading-relaxed">
                <h3 class="inline-flex items-center gap-1 text-xs mb-1">
                  <AppIcon name="book-open" size="xs" />
                  <span>路径识别、分话与标识规则：</span>
                </h3>
                <ul class="pl-4 grid gap-1">
                  <li>
                    <strong>单文件/合订 PDF</strong>：直接输入 <code>.pdf</code> 路径（如
                    <code>/storage/comics/与你相恋到生命尽头第1卷.pdf</code
                    >），系统将自动无损抽取画卷并智能切分章节。
                  </li>
                  <li>
                    <strong>单话图集</strong>：目录下直接平铺图片文件（如
                    <code>tiya-frames/frame_0001.webp</code>），自动收录为单话。
                  </li>
                  <li>
                    <strong>多话合集</strong>：目录下包含子文件夹或多个
                    <code>.pdf</code> 文件，自动拆分为多章节。
                  </li>
                  <li>
                    <strong>本地标识</strong>：车号栏留空时，用文件夹名或 PDF 文件名作标识（如
                    <code>2899054</code> → 印章 <code>LOC_2899054</code>）；无法得到可用
                    slug（如纯中文名）时改用收录时刻；已存在则加 <code>_1</code>。
                  </li>
                </ul>
              </div>
            </template>
          </FileStagingDropZone>
        </div>
      </section>

      <!-- Right Column: Catalog Card Form -->
      <section class="surface grid gap-4 p-fluid-5 max-sm:p-4" aria-labelledby="form-title">
        <h2 id="form-title" class="text-md font-display">② 典藏卡片与元数据</h2>

        <form class="grid gap-4" @submit.prevent="submit">
          <div class="field-group">
            <label class="form-label" for="meta-title">作品标题 *</label>
            <input
              id="meta-title"
              v-model="title"
              class="field-input field-input--lg"
              type="text"
              required
              placeholder="如：缇雅 (Tiya) 视频拆帧精选"
            />
          </div>

          <div class="grid-2">
            <div class="field-group">
              <label class="form-label" for="meta-slug">本地标识 Slug（选填，留空自动生成）</label>
              <div class="flex items-center">
                <span
                  class="px-2.5 py-2 border border-r-0 border-line rounded-l-2 bg-paper-1 font-mono text-xs text-accent-strong"
                  >LOC_</span
                >
                <input
                  id="meta-slug"
                  v-model="slugId"
                  class="field-input rounded-l-none"
                  type="text"
                  placeholder="tiya-frames"
                />
              </div>
            </div>

            <div class="field-group">
              <label class="form-label" for="meta-works">原作 / 企划</label>
              <input
                id="meta-works"
                v-model="works"
                class="field-input"
                type="text"
                placeholder="如：原创"
              />
            </div>
          </div>

          <div class="grid-2">
            <div class="field-group">
              <label class="form-label" for="meta-authors">创作者</label>
              <input
                id="meta-authors"
                v-model="authors"
                class="field-input"
                type="text"
                placeholder="如：自制 / 拆帧组"
              />
            </div>

            <div class="field-group">
              <label class="form-label" for="meta-actors">登场人物</label>
              <input
                id="meta-actors"
                v-model="actors"
                class="field-input"
                type="text"
                placeholder="如：缇雅"
              />
            </div>
          </div>

          <div class="field-group">
            <label class="form-label" for="meta-uploader">上传 / 整理者</label>
            <input
              id="meta-uploader"
              v-model="uploader"
              class="field-input"
              type="text"
              placeholder="如：lhvision"
            />
          </div>

          <div class="field-group">
            <label class="form-label">封面展示页码（轮播 4 张）</label>
            <CoverIndicesPicker v-model="coverIndices" :max-page="coverMaxPage" />
          </div>

          <div class="field-group">
            <label class="form-label">分类标签</label>
            <TagManager v-model="tags" source="local" />
          </div>

          <div class="field-group">
            <label class="form-label" for="meta-desc">作品叙述</label>
            <textarea
              id="meta-desc"
              v-model="description"
              class="field-textarea"
              rows="3"
              placeholder="填写真实的作品背景、拆帧来源或阅读说明…"
            />
          </div>

          <div class="flex justify-end gap-3 mt-2 max-sm:flex-col-reverse">
            <AppButton
              class="max-sm:w-full"
              variant="ghost"
              size="lg"
              type="button"
              @click="goUpFromCreate"
            >
              取消
            </AppButton>
            <AppButton
              variant="primary"
              size="lg"
              type="submit"
              class="px-fluid-5 max-sm:w-full"
              :loading="submitting || isUploading"
              :disabled="
                !title.trim() ||
                (mode === 'upload' && totalStagedFilesCount === 0) ||
                (mode === 'path' && !serverPath.trim())
              "
            >
              {{ submitting || isUploading ? '收录中…' : '确认创建并收录到纸间' }}
            </AppButton>
          </div>
        </form>
      </section>
    </div>
  </div>
</template>

<style scoped>
.create-grid {
  display: grid;
  grid-template-columns: if(media(width <= 960px): 1fr; else: minmax(0, 1.15fr) minmax(0, 0.85fr));
  gap: var(--space-5);
  align-items: start;
}

.multi-toggle > span {
  text-box: trim-both cap alphabetic;
}

.multi-toggle input {
  margin: 0;
  accent-color: var(--accent);
  flex-shrink: 0;
}

.chapter-tabs-bar {
  background: --mix(var(--paper-1), 40%);
}

.chapter-tab {
  border: 1px solid var(--line);
  background: var(--paper-0);
}

.chapter-tab.is-active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

@media (hover: hover) {
  .chap-del-btn:hover:not(:disabled):not(:active) {
    color: var(--accent-strong);
  }
}

.chap-del-btn:active:not(:disabled) {
  color: var(--accent-strong);
}

.pdf-breakdown-item {
  border: 1px solid var(--line);
  transition: border-color var(--duration-1) var(--ease-out);
}

.pdf-breakdown-item:hover {
  border-color: var(--accent);
}

.pdf-breakdown-item.is-active {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}

.pdf-item-title-input {
  border: 1px solid transparent;
  background: transparent;
  transition:
    background-color var(--duration-1) var(--ease-out),
    border-color var(--duration-1) var(--ease-out);
}

.pdf-item-title-input:focus {
  outline: none;
  background: var(--paper-1);
  border-color: var(--accent);
}

.path-guide code {
  font-family: var(--font-mono);
  color: var(--accent-strong);
}
</style>
