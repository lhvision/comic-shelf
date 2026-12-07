<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useIllustrationPool } from '@/composables/useIllustrationPool'
import { scheduleBackgroundTask } from '@/composables/useIdlePrefetch'

const props = withDefaults(
  defineProps<{
    src?: string
    variant?: 'page' | 'modal'
  }>(),
  {
    src: undefined,
    variant: 'page',
  },
)

const { getRandomStaticIllustration } = useIllustrationPool()
const illustrationSrc = computed(() => props.src || getRandomStaticIllustration())
// 页面级水印延后至首屏 LCP 之后再注入背景图，避免 22–90KB AVIF 抢占首屏带宽
const isReady = ref(props.variant !== 'page')
let cancelReadyTask: (() => void) | null = null

onMounted(() => {
  if (isReady.value) return
  cancelReadyTask = scheduleBackgroundTask(
    () => {
      cancelReadyTask = null
      isReady.value = true
    },
    { delay: 600, timeout: 2500 },
  )
})

onBeforeUnmount(() => {
  cancelReadyTask?.()
  cancelReadyTask = null
})

const watermarkStyle = computed(() =>
  isReady.value ? { backgroundImage: `url("${illustrationSrc.value}")` } : undefined,
)
</script>

<template>
  <div
    class="ambient-watermark"
    :class="[`is-${variant}`, { 'is-pending': !isReady }]"
    :style="watermarkStyle"
    aria-hidden="true"
  />
</template>

<style scoped>
.ambient-watermark {
  pointer-events: none;
  user-select: none;
  z-index: 0;
  overflow: hidden;
  background-repeat: no-repeat;
  background-size: cover;
  background-position: center;
  mix-blend-mode: if(media(prefers-color-scheme: dark): screen; else: multiply);
  transition: opacity var(--duration-2) var(--ease-out);
}

.ambient-watermark.is-pending {
  opacity: 0 !important;
}

/* 页面级别背景：固定铺满整个动态视口，全屏舒展覆盖 */
.ambient-watermark.is-page {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100dvh;
  /* 极浅纸质墨色融合，绝不干扰文字与看图 */
  opacity: if(media(prefers-color-scheme: dark): 0.055; else: 0.038);
  filter: if(
    media(prefers-color-scheme: dark): brightness(0.85) contrast(0.92); else: grayscale(12%)
      contrast(0.92);
  );
  mask-image: radial-gradient(
    ellipse at 50% 50%,
    black 40%,
    rgb(0 0 0 / 70%) 75%,
    transparent 100%
  );
  contain: strict;
  transform: translateZ(0);
}

/* 弹窗级别背景：撑满整个弹窗卡片 100% 区域，全幅舒展铺满 */
.ambient-watermark.is-modal {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: if(media(prefers-color-scheme: dark): 0.068; else: 0.048);
  filter: if(
    media(prefers-color-scheme: dark): brightness(0.85) contrast(0.92); else: grayscale(10%)
      contrast(0.92);
  );
  mask-image: radial-gradient(
    ellipse at 50% 50%,
    black 50%,
    rgb(0 0 0 / 60%) 80%,
    transparent 100%
  );
}
</style>
