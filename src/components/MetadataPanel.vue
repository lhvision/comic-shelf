<script setup lang="ts">
import { computed, watch } from 'vue'
import { useToggle } from '@vueuse/core'
import { DEFAULT_AUTO_UPDATE_INTERVAL_DAYS } from '@/api/modules/library'
import type { ComicMeta, DuplicateCheckMatch } from '@/types'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import AppTextClamp from '@/components/AppTextClamp.vue'
import AppChip from '@/components/AppChip.vue'
import { formatDateTime } from '@/utils/format'
import { getSourceIdLabel, getSourceShortName } from '@/utils/source'

const MAX_COLLAPSED_DESCRIPTION_LINES = 3
const MAX_COLLAPSED_DESCRIPTION_LENGTH = 90
const FULL_DATETIME_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/

function formatMetaDate(val: string | undefined): string {
  if (!val) return '—'
  return FULL_DATETIME_RE.test(val) ? formatDateTime(val) || val : val
}

const props = defineProps<{
  meta: ComicMeta
  mirrors?: DuplicateCheckMatch[]
  /** 是否仍处于书架概要构造的占位态（避免将尚未加载的上传者/简介误判为空） */
  loading?: boolean
}>()

const [descExpanded, toggleDesc] = useToggle(false)
const hasLongDescription = computed(() => {
  const desc = props.meta.description || ''
  return (
    desc.split('\n').length > MAX_COLLAPSED_DESCRIPTION_LINES ||
    desc.length > MAX_COLLAPSED_DESCRIPTION_LENGTH
  )
})

// 跨作品路由复用时自动复位叙述折叠状态
watch(
  () => props.meta.display_id,
  () => {
    descExpanded.value = false
  },
)

const fieldRows = computed(() => {
  const idLabel = getSourceIdLabel(props.meta.source)
  const rows = [
    { label: idLabel, value: props.meta.display_id, mono: true },
    { label: '作品', value: props.meta.works.join(' / ') || '—' },
    { label: '登场人物', value: props.meta.actors.join(' / ') || '—' },
    { label: '作者', value: props.meta.authors.join(' / ') || '佚名' },
    { label: '上传者', value: props.meta.uploader || (props.loading ? '加载中…' : '未返回') },
    { label: '页数', value: props.meta.page_count ? `${props.meta.page_count} P` : '—' },
    {
      label: '章节',
      value:
        (props.meta.chapters?.length ?? 0) > 1 ? `共 ${props.meta.chapters!.length} 话` : '单话',
      mono: true,
    },
    { label: '上架日期', value: formatMetaDate(props.meta.published_at), mono: true },
    { label: '更新日期', value: formatMetaDate(props.meta.updated_at), mono: true },
  ]
  if (props.meta.source !== 'local') {
    let statValue = '—'
    if (props.meta.views && props.meta.likes) {
      statValue = `${props.meta.views} 次观看 · ${props.meta.likes} 点击喜欢`
    } else if (props.meta.views) {
      const viewsStr = String(props.meta.views).trim()
      statValue =
        viewsStr.endsWith('热度') || viewsStr.endsWith('次观看') ? viewsStr : `${viewsStr} 热度`
    } else if (props.meta.likes) {
      statValue = `${props.meta.likes} 点击喜欢`
    }
    rows.push({
      label: '热度 / 喜欢',
      value: statValue,
    })
  }
  if (props.meta.custom_pages) {
    rows.push({
      label: '装订状态',
      value: '馆长重新装订（保护生效中）',
      mono: false,
    })
  }
  if (isMultiRemote.value) {
    rows.push({
      label: '追更状态',
      value: autoUpdateLabel.value,
      mono: false,
    })
  }
  return rows
})

const isMultiRemote = computed(() => {
  return (props.meta.chapters?.length ?? 0) > 1 && props.meta.source !== 'local'
})

const autoUpdateLabel = computed(() => {
  if (!isMultiRemote.value) return ''
  if (props.meta.custom_pages) return '已重新装订保护（跳过远端追更）'
  const interval = props.meta.auto_update_interval_days ?? DEFAULT_AUTO_UPDATE_INTERVAL_DAYS
  if (interval === 0) return '已关闭自动巡检'
  return `自动追更中（每 ${interval} 天巡检）`
})
</script>

<template>
  <section class="metadata-panel" aria-labelledby="meta-title">
    <div class="meta-head">
      <div class="meta-head-top">
        <span class="meta-id truncate" :title="meta.display_id">{{ meta.display_id }}</span>
        <span
          v-if="meta.custom_pages"
          class="custom-pages-badge"
          title="画卷已由馆长重新装订，已开启远端覆盖保护"
        >
          重新装订
        </span>
        <span
          v-else-if="
            isMultiRemote &&
            (meta.auto_update_interval_days ?? DEFAULT_AUTO_UPDATE_INTERVAL_DAYS) > 0
          "
          class="auto-update-badge"
          :title="`多章节连载作品，每 ${meta.auto_update_interval_days ?? DEFAULT_AUTO_UPDATE_INTERVAL_DAYS} 天自动巡检追更`"
        >
          追更中
        </span>
      </div>
      <AppTextClamp
        id="meta-title"
        as="h2"
        :lines="2"
        :text="meta.title"
        tooltip-side="bottom"
        tooltip-width="30rem"
      />

      <!-- Cross-source mirror banner (ADR 0031) -->
      <div v-if="mirrors && mirrors.length > 0" class="meta-mirrors-banner">
        <span class="mirror-banner-lead">
          <AppIcon name="book-open" size="xs" />
          <span>馆内亦藏：</span>
        </span>
        <div class="mirror-chips">
          <router-link
            v-for="m in mirrors"
            :key="`${m.source}-${m.source_id}`"
            :to="{ name: 'comic-detail', params: { source: m.source, sourceId: m.source_id } }"
            class="mirror-link-chip"
            :title="`前往查看【${getSourceShortName(m.source)}】《${m.title}》`"
          >
            <span class="mirror-src">【{{ getSourceShortName(m.source) }}】</span>
            <span class="mirror-title truncate">{{ m.title }}</span>
            <span v-if="m.page_count" class="mirror-p font-mono">{{ m.page_count }}P</span>
            <AppIcon name="arrow-right" size="xs" class="mirror-arrow" />
          </router-link>
        </div>
      </div>
    </div>

    <dl class="meta-grid">
      <div v-for="(row, idx) in fieldRows" :key="row.label" class="meta-row">
        <dt>{{ row.label }}</dt>
        <dd :data-mono="row.mono">
          <AppTextClamp
            as="span"
            :lines="2"
            :text="row.value"
            :mono="row.mono"
            tooltip-side="top"
            :tooltip-align="idx % 2 === 1 ? 'end' : 'start'"
            tooltip-width="26rem"
          />
        </dd>
      </div>
    </dl>

    <div class="meta-block">
      <h3>分类标签</h3>
      <div class="cluster">
        <AppChip v-for="tag in meta.tags" :key="tag">{{ tag }}</AppChip>
        <span v-if="meta.tags.length === 0" class="muted">无标签</span>
      </div>
    </div>

    <div class="meta-block">
      <div class="meta-block-header">
        <h3>叙述</h3>
        <AppButton
          v-if="hasLongDescription"
          variant="text"
          size="xs"
          class="desc-toggle-btn"
          :aria-expanded="descExpanded"
          aria-controls="meta-description"
          @click="toggleDesc()"
        >
          {{ descExpanded ? '收起' : '展开全文' }}
          <template #suffix>
            <AppIcon
              name="chevron-down"
              size="xs"
              class="desc-chevron"
              :class="{ 'is-rotated': descExpanded }"
            />
          </template>
        </AppButton>
      </div>
      <div
        class="description"
        :class="{
          'is-toggleable': hasLongDescription,
          'is-expanded': descExpanded && hasLongDescription,
        }"
      >
        <div class="description-clip">
          <p
            id="meta-description"
            class="description-content"
            :class="{
              'is-clamped': !descExpanded && hasLongDescription,
              'is-expanded': descExpanded && hasLongDescription,
            }"
          >
            {{ meta.description || (loading ? '正在载入作品简介…' : '原页面没有填写叙述。') }}
          </p>
        </div>
      </div>
    </div>

    <p v-if="meta.source_url" class="source-link">
      来源：
      <a :href="meta.source_url" target="_blank" rel="noreferrer noopener">
        {{ meta.source_url }}
      </a>
    </p>
  </section>
</template>

<style scoped>
.metadata-panel {
  container-type: inline-size;
  display: grid;
  gap: var(--space-5);
  min-width: 0;
  max-width: 100%;
}

.meta-head {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
  max-width: 100%;
}

.meta-head h2,
.meta-head :deep(h2) {
  margin: 0;
  font-size: var(--text-xl);
  line-height: var(--leading-tight);
  letter-spacing: -0.01em;
  overflow-wrap: anywhere;
}

.meta-head-top {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  justify-content: space-between;
  min-width: 0;
  max-width: 100%;
}

.meta-id {
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-1);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--accent-strong);
  min-width: 0;
  max-width: 100%;
  flex: 0 1 auto;
  text-fit: if(supports(text-fit: shrink): shrink; else: none);
}

.custom-pages-badge,
.auto-update-badge {
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--accent);
  border-radius: var(--radius-1);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--accent);
  background: var(--accent-soft);
  white-space: nowrap;
  flex-shrink: 0;
}

.meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-block: 1px solid var(--line);
}

.meta-row {
  display: grid;
  grid-template-columns: minmax(4.8rem, 0.45fr) minmax(0, 1fr);
  gap: var(--space-3);
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--line);
  min-width: 0;
}

.meta-row:nth-child(odd) {
  padding-right: var(--space-4);
}

.meta-row:nth-child(even) {
  padding-left: var(--space-4);
  border-left: 1px solid var(--line);
}

.meta-row:last-child {
  border-bottom: 0;
}

/* 现代渐进增强轨：CSS Gap Decorations (Chrome 149+) 原生网格装饰线体系 */
@supports (row-rule: 1px solid red) {
  .meta-grid {
    column-gap: var(--space-8);
    column-rule: 1px solid var(--line);
    row-rule: 1px solid var(--line);
    column-rule-visibility-items: between;
  }

  .meta-row {
    border-bottom: 0;
  }

  .meta-row:nth-child(odd),
  .meta-row:nth-child(even) {
    padding-inline: 0;
    border-left: 0;
  }
}

.meta-row dt {
  color: var(--ink-2);
  font-size: var(--text-xs);
  font-weight: 600;
  letter-spacing: 0.06em;
}

.meta-row dd {
  min-width: 0;
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.meta-row dd[data-mono='true'] {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
}

.meta-block {
  min-width: 0;
  max-width: 100%;
}

.meta-block h3 {
  font-family: var(--font-body);
  font-size: var(--text-xs);
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--ink-2);
  margin-bottom: var(--space-2);
}

.meta-block-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.meta-block-header h3 {
  margin-bottom: 0;
}

.desc-toggle-btn {
  color: var(--accent-strong);
}

@media (hover: hover) {
  .desc-toggle-btn:hover:not(:disabled):not(:active) {
    background-color: var(--accent-soft);
  }
}

.desc-toggle-btn:active:not(:disabled) {
  background-color: --mix(var(--accent), 24%);
}

.desc-chevron {
  transition: if(
    media(prefers-reduced-motion: reduce): none; else: transform var(--duration-2)
      var(--ease-spring);
  );
}

.desc-chevron.is-rotated {
  transform: rotate(180deg);
}

.description,
:deep(.description) {
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--line);
  border-radius: var(--radius-2);
  background: --mix(var(--paper-1), 50%);
  color: var(--ink-1);
  font-size: var(--text-sm);
  line-height: var(--leading-body);
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}

.description-content {
  margin: 0;
  line-height: var(--leading-body);
  white-space: pre-line;
  overflow: clip;
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  interpolate-size: allow-keywords;
  transition: if(
    media(prefers-reduced-motion: reduce): none; else: height var(--duration-2) var(--ease-out);
  );
}

.description-content.is-clamped {
  height: 3lh;
  mask-image: linear-gradient(to bottom, black calc(100% - 1.2lh), transparent 100%);
}

.description-content.is-expanded {
  height: auto;
  mask-image: none;
}

/* Safari 27.3 尚未支持 interpolate-size：回退至 Grid 轨道 0fr ⇄ 1fr 平滑展开 */
@supports not (interpolate-size: allow-keywords) {
  .description.is-toggleable .description-clip {
    display: grid;
    grid-template-rows: minmax(3lh, 0fr);
    transition: if(
      media(prefers-reduced-motion: reduce): none; else: grid-template-rows var(--duration-2)
        var(--ease-out)
    );
    mask-image: linear-gradient(to bottom, black calc(100% - 1.2lh), transparent 100%);
  }

  .description.is-toggleable.is-expanded .description-clip {
    grid-template-rows: minmax(3lh, 1fr);
    mask-image: none;
  }

  .description.is-toggleable .description-content {
    height: auto;
    min-height: 0;
    mask-image: none;
    transition: none;
  }
}

.muted {
  color: var(--ink-2);
  font-size: var(--text-sm);
}

.source-link {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--ink-2);
  overflow-wrap: anywhere;
}

.source-link a {
  color: var(--accent-strong);
  text-decoration: underline;
  text-underline-offset: 3px;
}

/* 仅在面板容器自身过窄（如手机端或极窄半屏）时退化为单列；桌面端 detail-hero 右栏约 452px，保留双列 */
@container (width <= 400px) {
  .meta-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .meta-row:nth-child(odd),
  .meta-row:nth-child(even) {
    padding-inline: 0;
    border-left: 0;
  }

  .description,
  :deep(.description) {
    padding: var(--space-2-5) var(--space-3);
  }
}

.meta-mirrors-banner {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-2);
  padding: var(--space-1-5) var(--space-2-5);
  background: --mix(var(--amber), 8%, var(--paper-1));
  border: 1px solid --mix(var(--amber), 25%);
  border-radius: var(--radius-2);
  font-size: var(--text-xs);
}

.mirror-banner-lead {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  color: var(--amber);
  font-weight: 600;
  flex-shrink: 0;
}

.mirror-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.mirror-link-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 0.125rem 0.5rem;
  background: var(--paper-0);
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  color: var(--ink-0);
  text-decoration: none;
  font-size: var(--text-caption);
  transition:
    border-color var(--duration-1) var(--ease-out),
    color var(--duration-1) var(--ease-out),
    transform var(--duration-1) var(--ease-out);
}

.mirror-link-chip:hover {
  border-color: var(--amber);
  color: var(--amber);
  transform: translateY(-1px);
}

.mirror-src {
  font-weight: 600;
  color: var(--amber);
}

.mirror-title {
  max-width: 14rem;
}

.mirror-p {
  color: var(--ink-2);
  font-size: var(--text-caption);
}

.mirror-arrow {
  color: var(--ink-2);
}
</style>
