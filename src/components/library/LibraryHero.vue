<script setup lang="ts">
/**
 * 书架首屏（Hero）—— 品牌大宋体双行标题 + 导语 + 三项藏书票统计 + 来源直达收录入口 / 单源收录工作台。
 * 统计数字与当前来源由父级传入，本组件负责排版、文案与来源快捷导航。
 */
import { computed } from 'vue'
import { DEFAULT_PROVIDERS } from '@/api/client'
import { ALL_LIBRARY_SOURCES, isComicSource } from '@/utils/source'
import type { ComicSource, ProviderInfo } from '@/types'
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
    activeSource: ALL_LIBRARY_SOURCES,
    canWrite: false,
    providers: () => DEFAULT_PROVIDERS,
  },
)

const SOURCE_HERO_TITLES: Record<ComicSource, string> = {
  jm: '禁漫藏卷，\n入册安放。',
  picacg: '哔咔画集，\n纸间定格。',
  local: '本地原卷，\n工坊自裁。',
  copymanga: '拷贝长卷，\n随心畅阅。',
}

const SOURCE_HERO_LEDES: Record<ComicSource, string> = {
  jm: '集中整理禁漫车号藏卷，按需预热封面与分页画卷；存档后随时重阅，断绝远端网络波动。',
  picacg: '收录哔咔分卷与原画，多 CDN 容灾分流；本地优先存储，告别网页打不开与加载中断。',
  local:
    '扫描服务器本地目录或拆帧图集，自由装订多卷；完全属于你个人的离线画室，不依赖任何外部网络。',
  copymanga: '收录拷贝漫画连载分话与单行本卷册；纯净解密持久化，支持全本存档与继续阅读。',
}

const heroTitle = computed(() =>
  isComicSource(props.activeSource)
    ? SOURCE_HERO_TITLES[props.activeSource]
    : '读过的，\n都收进纸间。',
)
const heroTitleLines = computed(() => heroTitle.value.split('\n'))
const heroLede = computed(() =>
  isComicSource(props.activeSource)
    ? SOURCE_HERO_LEDES[props.activeSource]
    : '纸间是私人漫画收藏夹：把看过的作品收进来，喜欢的打上标记，之后只从本地打开与重读，不再给漫画站添重复请求。',
)
</script>

<template>
  <header class="hero container" :class="{ 'hero--single': !$slots.import }">
    <div class="hero-copy">
      <!-- 处于单源收录模式时，提供清晰的返回逃生通道 -->
      <div v-if="activeSource" class="hero-source-breadcrumb">
        <router-link to="/" class="hero-back-link touch-target--y">
          <AppIcon name="arrow-left" size="xs" />
          <span>返回全部藏书</span>
        </router-link>
      </div>

      <h1>
        <template v-for="(line, idx) in heroTitleLines" :key="idx">
          {{ line }}<br v-if="idx < heroTitleLines.length - 1" class="hero-br" />
        </template>
      </h1>
      <p class="hero-lede">{{ heroLede }}</p>

      <dl class="hero-stats">
        <div class="hero-stat-item">
          <dt>本藏书</dt>
          <dd>{{ bookCount }}</dd>
        </div>
        <div class="hero-stat-item">
          <dt>页已存档</dt>
          <dd>{{ cachedPages }}</dd>
        </div>
        <div class="hero-stat-item">
          <dt>页总藏量</dt>
          <dd>{{ totalPages }}</dd>
        </div>
      </dl>

      <!-- 全部视图下的轻量直达收录入口 -->
      <div v-if="!activeSource && canWrite && providers.length" class="hero-source-actions">
        <span class="hero-source-label">收录新卷：</span>
        <div class="hero-source-group">
          <router-link
            v-for="provider in providers"
            :key="provider.key"
            :to="{ path: '/', query: { source: provider.key } }"
            class="hero-source-pill touch-target--y"
          >
            <AppIcon name="plus" size="xs" />
            <span>{{ provider.short_label || provider.label }}</span>
          </router-link>
        </div>
      </div>
    </div>

    <!-- 收录面板由父级塞入，保持 ImportPanel 独立可复用 -->
    <slot name="import" />
  </header>
</template>

<style scoped>
.hero {
  display: grid;
  grid-template-columns: minmax(17rem, 0.85fr) minmax(22rem, 1.35fr);
  gap: var(--space-8);
  align-items: center;
  padding-block: var(--space-8) var(--space-6);
}

.hero.hero--single {
  grid-template-columns: 1fr;
  max-width: 48rem;
  padding-block: var(--space-6) var(--space-4);
}

.hero-copy {
  min-width: 0;
}

.hero h1 {
  font-size: var(--text-3xl);
  letter-spacing: 0.01em;
}

.hero-lede {
  max-width: 38rem;
  margin-top: var(--space-4);
  color: var(--ink-1);
}

.hero-stats {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-6);
  margin-top: var(--space-6);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
  font-variant-numeric: tabular-nums;
}

.hero-stat-item {
  display: grid;
  gap: var(--space-0-5);
}

.hero-stats dd {
  order: -1;
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: 600;
  line-height: 1.1;
  color: var(--accent-strong);
}

.hero-stats dt {
  font-size: var(--text-xs);
  color: var(--ink-2);
}

.hero-source-breadcrumb {
  margin-bottom: var(--space-3);
}

.hero-back-link {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--text-xs);
  color: var(--ink-2);
  transition: color var(--duration-1) var(--ease-out);
}

@media (hover: hover) {
  .hero-back-link:hover {
    color: var(--accent-strong);
  }
}

.hero-source-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-4);
  font-size: var(--text-xs);
}

.hero-source-label {
  color: var(--ink-2);
  user-select: none;
}

.hero-source-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.hero-source-pill {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-2-5);
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: --mix(var(--paper-0), 70%, var(--paper-1));
  color: var(--ink-1);
  font-size: var(--text-xs);
  line-height: 1.2;
  transition:
    border-color var(--duration-1) var(--ease-out),
    color var(--duration-1) var(--ease-out),
    background-color var(--duration-1) var(--ease-out),
    box-shadow var(--duration-1) var(--ease-out);
}

@media (hover: hover) {
  .hero-source-pill:hover {
    border-color: var(--accent);
    color: var(--accent-strong);
    background: var(--paper-0);
    box-shadow: var(--shadow-1);
  }
}

@media (pointer: coarse) {
  .hero-source-group {
    row-gap: var(--space-4);
  }
}

@media (max-width: 960px) {
  .hero {
    grid-template-columns: 1fr;
    gap: var(--space-4);
    padding-block: var(--space-5) var(--space-4);
  }
}

@media (max-width: 680px) {
  .hero,
  .hero.hero--single {
    padding-block: var(--space-4) var(--space-2);
    gap: var(--space-3);
  }

  .hero-lede {
    display: none;
  }

  .hero h1 {
    font-size: var(--text-xl);
  }

  .hero-br {
    display: none;
  }

  .hero-stats {
    align-items: baseline;
    gap: var(--space-3);
    margin-top: var(--space-2);
    padding-top: 0;
    border-top: none;
  }

  .hero-stat-item {
    display: inline-flex;
    align-items: baseline;
    gap: var(--space-1);
  }

  .hero-stats dd {
    font-size: var(--text-md);
  }

  .hero-stats dt {
    font-size: var(--text-caption);
  }

  .hero-source-actions {
    margin-top: var(--space-3);
    gap: var(--space-1-5);
  }
}
</style>
