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
  <header
    class="hero container grid items-center gap-fluid-8 max-md:gap-4 max-sm:gap-3"
    :class="
      !$slots.import
        ? 'hero--single pt-fluid-6 pb-4 max-sm:pt-4 max-sm:pb-2'
        : 'pt-fluid-8 pb-fluid-6 max-md:pt-fluid-5 max-md:pb-4 max-sm:pt-4 max-sm:pb-2'
    "
  >
    <div class="min-w-0">
      <!-- 处于单源收录模式时，提供清晰的返回逃生通道 -->
      <div v-if="activeSource" class="mb-3">
        <router-link
          to="/"
          class="touch-target--y relative inline-flex items-center gap-1 text-xs text-ink-2 transition-colors hover-only:hover:text-accent-strong"
        >
          <AppIcon name="arrow-left" size="xs" />
          <span>返回全部藏书</span>
        </router-link>
      </div>

      <h1 class="text-3xl tracking-[0.01em] max-sm:text-xl">
        <template v-for="(line, idx) in heroTitleLines" :key="idx">
          {{ line }}<br v-if="idx < heroTitleLines.length - 1" class="max-sm:hidden" />
        </template>
      </h1>
      <p class="max-w-[38rem] mt-4 text-ink-1 max-sm:hidden">{{ heroLede }}</p>

      <dl
        class="flex flex-wrap gap-fluid-6 mt-fluid-6 pt-4 border-t border-line tabular-nums max-sm:items-baseline max-sm:gap-3 max-sm:mt-2 max-sm:pt-0 max-sm:border-t-0"
      >
        <div class="grid gap-0.5 max-sm:inline-flex max-sm:items-baseline max-sm:gap-1">
          <dt class="text-xs text-ink-2 max-sm:text-caption">本藏书</dt>
          <dd
            class="-order-1 font-display text-lg font-semibold leading-[1.1] text-accent-strong max-sm:text-md"
          >
            {{ bookCount }}
          </dd>
        </div>
        <div class="grid gap-0.5 max-sm:inline-flex max-sm:items-baseline max-sm:gap-1">
          <dt class="text-xs text-ink-2 max-sm:text-caption">页已存档</dt>
          <dd
            class="-order-1 font-display text-lg font-semibold leading-[1.1] text-accent-strong max-sm:text-md"
          >
            {{ cachedPages }}
          </dd>
        </div>
        <div class="grid gap-0.5 max-sm:inline-flex max-sm:items-baseline max-sm:gap-1">
          <dt class="text-xs text-ink-2 max-sm:text-caption">页总藏量</dt>
          <dd
            class="-order-1 font-display text-lg font-semibold leading-[1.1] text-accent-strong max-sm:text-md"
          >
            {{ totalPages }}
          </dd>
        </div>
      </dl>

      <!-- 全部视图下的轻量直达收录入口 -->
      <div
        v-if="!activeSource && canWrite && providers.length"
        class="flex items-center flex-wrap gap-2 mt-4 text-xs max-sm:mt-3 max-sm:gap-1.5"
      >
        <span class="text-ink-2 select-none">收录新卷：</span>
        <div class="flex items-center flex-wrap gap-2 pointer-coarse:gap-y-4">
          <router-link
            v-for="provider in providers"
            :key="provider.key"
            :to="{ path: '/', query: { source: provider.key } }"
            class="hero-source-pill touch-target--y relative inline-flex items-center gap-1 py-1 px-2.5 border border-line rounded-pill text-ink-1 text-xs leading-[1.2]"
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
  grid-template-columns: minmax(17rem, 0.85fr) minmax(22rem, 1.35fr);
}

.hero.hero--single {
  grid-template-columns: 1fr;
  max-width: 48rem;
}

.hero-source-pill {
  background-color: --mix(var(--paper-0), 70%, var(--paper-1));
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
    background-color: var(--paper-0);
    box-shadow: var(--shadow-1);
  }
}

@media (width <= 960px) {
  .hero {
    grid-template-columns: 1fr;
  }
}
</style>
