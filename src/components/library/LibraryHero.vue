<script setup lang="ts">
/**
 * 书架顶部报头（Masthead / Source Workbench）——
 * - 全部藏书视图：收敛为单行紧凑案头报头条（标题 + 内联 tabular-nums 统计 + 单一「收录新卷」下拉入口），
 *   消除与顶栏重复的来源导航排，让首屏直达封面；
 * - 单源收录视图：保留精炼来源标识、返回逃生通道与右侧收录工作台。
 */
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { DEFAULT_PROVIDERS } from '@/api/client'
import { ALL_LIBRARY_SOURCES } from '@/utils/source'
import type { DropdownOption, ProviderInfo } from '@/types'
import AppButton from '@/components/AppButton.vue'
import AppDropdown from '@/components/AppDropdown.vue'
import AppIcon from '@/components/AppIcon.vue'

const props = withDefaults(
  defineProps<{
    bookCount: number
    cachedPages: number
    totalPages: number
    activeSource?: string
    canWrite?: boolean
    providers?: ProviderInfo[]
  }>(),
  {
    bookCount: 0,
    cachedPages: 0,
    totalPages: 0,
    activeSource: ALL_LIBRARY_SOURCES,
    canWrite: false,
    providers: () => DEFAULT_PROVIDERS,
  },
)

const router = useRouter()

const SOURCE_HERO_TITLES: Record<string, string> = {
  jm: '禁漫藏卷',
  picacg: '哔咔画集',
  local: '本地原卷',
  copymanga: '拷贝长卷',
}

const SOURCE_HERO_LEDES: Record<string, string> = {
  jm: '输入禁漫车号收录入库，按需预热封面与画卷，缓存后仅读本地。',
  picacg: '收录哔咔分卷与原画，多 CDN 容灾分流，本地优先持久保存。',
  local: '扫描服务器目录或上传图集与 PDF，自由装订完全离线的私人画卷。',
  copymanga: '收录拷贝漫画连载分话与单行本，支持自动解密与后续追更。',
}

const heroTitle = computed(() => SOURCE_HERO_TITLES[props.activeSource] ?? '纸间藏书')
const sourceLede = computed(() => SOURCE_HERO_LEDES[props.activeSource] ?? '')

const ingestOptions = computed<DropdownOption<string>[]>(() =>
  props.providers.map((provider) => ({
    key: provider.key,
    label: provider.short_label || provider.label,
    hint: provider.key === 'local' ? '上传 / 扫描目录' : '进入收录工作台',
  })),
)

function onSelectIngest(option: DropdownOption<string>) {
  void router.push({ path: '/', query: { source: option.key } })
}
</script>

<template>
  <section class="hero container" :class="{ 'hero--masthead': !$slots.import }">
    <div class="hero-copy">
      <!-- 处于单源收录模式时，提供清晰的返回逃生通道 -->
      <div v-if="activeSource" class="hero-source-breadcrumb">
        <router-link to="/" class="hero-back-link touch-target--y">
          <AppIcon name="arrow-left" size="xs" />
          <span>返回全部藏书</span>
        </router-link>
      </div>

      <div class="hero-headline-row">
        <h1>{{ heroTitle }}</h1>
        <div class="hero-stats" aria-label="书库统计">
          <span class="hero-stat-item"> <strong>{{ bookCount }}</strong> 本藏书 </span>
          <span class="hero-stat-sep" aria-hidden="true">·</span>
          <span class="hero-stat-item">
            <strong>{{ cachedPages }}</strong> / {{ totalPages }} 页已缓存
          </span>
        </div>
      </div>

      <p v-if="sourceLede" class="hero-lede">{{ sourceLede }}</p>
    </div>

    <!-- 全部视图下的单一「收录新卷」下拉入口，避免与顶栏来源导航重复 -->
    <div v-if="!activeSource && canWrite && providers.length" class="hero-source-actions">
      <AppDropdown
        :options="ingestOptions"
        align="end"
        aria-label="选择收录来源"
        @select="onSelectIngest"
      >
        <template #trigger="{ triggerAttrs }">
          <AppButton
            v-bind="triggerAttrs"
            variant="soft"
            size="sm"
            icon="plus"
            title="选择来源收录新作品"
          >
            收录新卷
          </AppButton>
        </template>
      </AppDropdown>
    </div>

    <!-- 收录面板由父级塞入，保持 ImportPanel 独立可复用 -->
    <slot name="import" />
  </section>
</template>

<style scoped>
.hero {
  display: grid;
  grid-template-columns: minmax(17rem, 0.85fr) minmax(22rem, 1.35fr);
  gap: var(--space-6);
  align-items: center;
  padding-block: var(--space-5) var(--space-4);
}

.hero.hero--masthead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3) var(--space-5);
  padding-block: var(--space-5) var(--space-2);
}

.hero-copy {
  min-width: 0;
}

.hero-headline-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-2) var(--space-4);
}

.hero h1 {
  font-size: var(--text-2xl);
  letter-spacing: -0.02em;
}

.hero.hero--masthead h1 {
  font-size: var(--text-xl);
}

.hero-lede {
  max-width: 34rem;
  margin-top: var(--space-2-5);
  font-size: var(--text-sm);
  color: var(--ink-1);
}

.hero-stats {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-2);
  font-size: var(--text-sm);
  color: var(--ink-2);
  font-variant-numeric: tabular-nums;
}

.hero-stat-item {
  display: inline-flex;
  align-items: baseline;
  gap: var(--space-1);
}

.hero-stats strong {
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-weight: 600;
  line-height: 1.1;
  color: var(--accent-strong);
  font-variant-numeric: tabular-nums;
}

.hero-stat-sep {
  color: var(--line-strong);
}

.hero-source-breadcrumb {
  margin-bottom: var(--space-2);
}

.hero-back-link {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--text-sm);
  color: var(--ink-2);
  text-decoration: none;
  transition: color var(--duration-1) var(--ease-out);
}

.hero-back-link:hover {
  color: var(--accent-strong);
}

.hero-back-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.hero-source-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

@media (max-width: 960px) {
  .hero {
    grid-template-columns: 1fr;
    gap: var(--space-4);
    padding-block: var(--space-4) var(--space-3);
  }
}

@media (max-width: 680px) {
  .hero,
  .hero.hero--masthead {
    padding-block: var(--space-3) var(--space-2);
    gap: var(--space-2-5);
  }

  .hero-lede {
    display: none;
  }

  .hero h1,
  .hero.hero--masthead h1 {
    font-size: var(--text-lg);
    line-height: 1.25;
  }

  .hero-stats {
    font-size: var(--text-xs);
  }

  .hero-stats strong {
    font-size: var(--text-sm);
  }
}
</style>
