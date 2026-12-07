<script setup lang="ts">
import { ref, useTemplateRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import AppButton from '@/components/AppButton.vue'
import { coverSrcset } from '@/api/client'
import { defineLazyModal, MODAL_LOAD_ERROR_MESSAGE } from '@/composables/useLazyModal'
import { useToast } from '@/composables/useToast'
import { prefersReducedMotion } from '@/utils/is'
import { clamp } from '@/utils/math'

const props = defineProps<{
  covers: string[]
  title: string
}>()

const { toast } = useToast()
const track = useTemplateRef<HTMLElement>('track')
const activeIndex = ref(0)
const parallaxOpen = ref(false)
const parallaxEverOpened = ref(false)

const CoverParallaxModal = defineLazyModal(
  () => import('@/components/CoverParallaxModal.vue'),
  () => {
    parallaxEverOpened.value = false
    parallaxOpen.value = false
    toast(MODAL_LOAD_ERROR_MESSAGE, 'error')
  },
)

// 详情页互跳时组件被复用，换书后归位到首张封面，避免箭头禁用态沿用上一本的索引
watch(
  () => props.covers,
  () => {
    activeIndex.value = 0
    if (track.value) track.value.scrollLeft = 0
  },
)

function openParallaxModal() {
  syncActiveIndexFromScroll()
  parallaxEverOpened.value = true
  parallaxOpen.value = true
}

function findClosestSlideIndex(): number {
  const el = track.value
  if (!el) return activeIndex.value
  const slides = Array.from(el.querySelectorAll<HTMLElement>('.cover-slide'))
  if (!slides.length) return 0

  const trackCenter = el.scrollLeft + el.clientWidth / 2
  let closestIndex = 0
  let minDistance = Number.POSITIVE_INFINITY

  for (let i = 0; i < slides.length; i++) {
    const slide = slides[i]
    if (!slide) continue
    const slideCenter = slide.offsetLeft + slide.offsetWidth / 2
    const dist = Math.abs(slideCenter - trackCenter)
    if (dist < minDistance) {
      minDistance = dist
      closestIndex = i
    }
  }

  return closestIndex
}

function syncActiveIndexFromScroll() {
  const el = track.value
  if (!el || el.clientWidth <= 0) return
  activeIndex.value = findClosestSlideIndex()
}

useEventListener(track, 'scrollend', syncActiveIndexFromScroll)

function scrollToSlide(slide: HTMLElement | null) {
  if (!slide) return
  slide.scrollIntoView({
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    inline: 'center',
    block: 'nearest',
  })
}

function scrollByStep(direction: number) {
  const el = track.value
  if (!el) return
  const slides = Array.from(el.querySelectorAll<HTMLElement>('.cover-slide'))
  if (!slides.length) return

  const baseIndex = el.clientWidth > 0 ? findClosestSlideIndex() : activeIndex.value
  const targetIndex = clamp(baseIndex + direction, 0, slides.length - 1)
  activeIndex.value = targetIndex
  scrollToSlide(slides[targetIndex] ?? null)
}

function onSlideClick(index: number) {
  activeIndex.value = index
  const el = track.value
  if (!el) return
  const slides = el.querySelectorAll<HTMLElement>('.cover-slide')
  scrollToSlide(slides[index] ?? null)
}
</script>

<template>
  <div class="cover-carousel">
    <div v-if="covers.length > 1" class="carousel-actions">
      <AppButton
        class="carousel-arrow"
        shape="circle"
        variant="ghost"
        size="md"
        icon="arrow-left"
        :disabled="activeIndex <= 0"
        aria-label="上一张封面"
        title="上一张封面"
        @click="scrollByStep(-1)"
      />
      <AppButton
        class="carousel-arrow"
        shape="circle"
        variant="ghost"
        size="md"
        icon="arrow-right"
        :disabled="activeIndex >= covers.length - 1"
        aria-label="下一张封面"
        title="下一张封面"
        @click="scrollByStep(1)"
      />
    </div>

    <div
      ref="track"
      class="cover-track scrollbar-none"
      tabindex="0"
      role="region"
      :aria-label="`${title} 封面预览`"
    >
      <figure
        v-for="(cover, index) in covers"
        :key="cover"
        class="cover-slide"
        role="button"
        tabindex="0"
        :aria-label="`居中展示第 ${index + 1} 张封面`"
        @click="onSlideClick(index)"
        @keydown.enter.prevent="onSlideClick(index)"
        @keydown.space.prevent="onSlideClick(index)"
      >
        <div
          class="cover-slide-inner"
          :style="index === 0 ? { viewTransitionName: 'comic-cover-active' } : undefined"
        >
          <img
            class="cover-image"
            :src="cover"
            :srcset="coverSrcset(cover)"
            sizes="(max-width: 680px) 120px, 360px"
            width="360"
            height="498"
            :alt="`${title} 第 ${index + 1} 页封面`"
            :loading="index < 2 ? 'eager' : 'lazy'"
            :fetchpriority="index === 0 ? 'high' : index >= 2 ? 'low' : undefined"
            decoding="async"
          />
          <span class="cover-label">{{ String(index + 1).padStart(2, '0') }}</span>
        </div>
        <figcaption class="cover-caption">
          <span class="cover-no">{{ String(index + 1).padStart(2, '0') }}</span>
          <span>封面 / 首页 {{ index + 1 }}</span>
        </figcaption>
      </figure>
    </div>

    <div v-if="props.covers.length > 0" class="carousel-toolbar">
      <AppButton
        class="parallax-trigger"
        variant="ghost"
        size="xs"
        icon="eye"
        title="按需开启封面立体视差鉴赏"
        @click="openParallaxModal"
      >
        立体鉴赏
      </AppButton>
    </div>

    <CoverParallaxModal
      v-if="parallaxEverOpened"
      v-model:open="parallaxOpen"
      :covers="covers"
      :title="title"
      :initial-index="activeIndex"
    />
  </div>
</template>

<style scoped>
.cover-carousel {
  position: relative;
}

.cover-track {
  position: relative;
  display: flex;
  gap: clamp(1rem, 3vw, 2rem);
  overflow-x: auto;
  overflow-y: hidden;
  /* 移动端封面顶部给返回按钮留一条窄空间，左右切换保持 PC 同款居中位置 */
  padding-block: if(
      media(width <= 680px): calc(var(--control-xs) + var(--space-3)); else: var(--space-5)
    )
    var(--space-4);
  padding-inline: max(var(--space-4), calc((100% - 16rem) / 2));
  scroll-snap-type: x mandatory;
  scroll-behavior: if(media(prefers-reduced-motion: reduce): auto; else: smooth);
}

.cover-slide {
  --_focus-offset: 4px;
  --_focus-radius: var(--radius-2);
  flex: 0 0 min(15rem, 68vw);
  scroll-snap-align: center;
  scroll-snap-stop: always;
  margin: 0;
  cursor: pointer;
}

.cover-slide-inner {
  position: relative;
  aspect-ratio: 3 / 4.15;
  overflow: hidden;
  border-radius: var(--radius-2);
  border: 1px solid --mix(var(--ink-0), 16%);
  background: var(--paper-2);
  box-shadow: var(--shadow-2);
}

.cover-image {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.cover-label {
  position: absolute;
  right: var(--space-2);
  bottom: var(--space-2);
  padding: var(--space-0-5) var(--space-2);
  background: var(--reader-scrim-strong);
  color: var(--reader-ink);
  border-radius: var(--radius-1);
  font-family: var(--font-mono);
  font-size: var(--text-caption);
  font-size-adjust: ch-width 0.48;
  letter-spacing: 0.08em;
}

.cover-caption {
  display: flex;
  justify-content: space-between;
  margin-top: var(--space-2);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  color: var(--ink-2);
}

.cover-no {
  color: var(--accent-strong);
  letter-spacing: 0.1em;
}

.carousel-actions {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 5;
  display: flex;
  justify-content: space-between;
  width: min(58rem, calc(100% - 1rem));
  translate: -50% -50%;
  pointer-events: none;
}

.carousel-arrow {
  pointer-events: auto;
}

.carousel-toolbar {
  display: flex;
  justify-content: center;
  margin-top: var(--space-1);
}

.parallax-trigger {
  color: var(--ink-2);
}

.parallax-trigger:hover {
  color: var(--ink-0);
}

/* Scroll-driven cover-flow (natively supported in Chromium 139+ & Safari/iOS 27.3+). */
@media (prefers-reduced-motion: no-preference) {
  .cover-slide {
    view-timeline-name: --cover-slide;
    view-timeline-axis: inline;
    animation-name: cover-flow;
    animation-duration: auto;
    animation-timing-function: linear;
    animation-fill-mode: both;
    animation-timeline: --cover-slide;
    animation-range: cover 0% cover 100%;
    perspective: 42rem;
    transform-style: preserve-3d;
  }

  .cover-slide-inner {
    animation-name: cover-shade;
    animation-duration: auto;
    animation-timing-function: linear;
    animation-fill-mode: both;
    animation-timeline: --cover-slide;
    animation-range: cover 0% cover 100%;
  }
}

@keyframes cover-flow {
  0% {
    transform: translateX(-30%) rotateY(-38deg) translateZ(-5rem) scale(0.72);
    opacity: 0.3;
  }
  45% {
    transform: translateX(0) rotateY(0deg) translateZ(1.2rem) scale(1.05);
    opacity: 1;
  }
  55% {
    transform: translateX(0) rotateY(0deg) translateZ(1.2rem) scale(1.05);
    opacity: 1;
  }
  100% {
    transform: translateX(30%) rotateY(38deg) translateZ(-5rem) scale(0.72);
    opacity: 0.3;
  }
}

@keyframes cover-shade {
  0% {
    filter: brightness(0.55);
  }
  45%,
  55% {
    filter: none;
  }
  100% {
    filter: brightness(0.55);
  }
}

/* 原生 CSS Carousel (Chrome 135+ / CSS Overflow 5) 渐进增强：
   在支持的现代浏览器中，由内核直接生成无 JS 纸印指示标记 */
@supports (scroll-marker-group: after) {
  .cover-track {
    scroll-marker-group: after;
  }

  .cover-slide::scroll-marker {
    content: '';
    display: inline-block;
    width: 0.5rem;
    height: 0.5rem;
    padding: if(media(pointer: coarse): 0.625rem; else: 0);
    background-clip: content-box;
    border-radius: var(--radius-pill);
    background-color: var(--line-strong);
    cursor: pointer;
    transition: if(
      media(prefers-reduced-motion: reduce): background-color var(--duration-1) var(--ease-out);
        else: background-color var(--duration-2) var(--ease-out),
      transform var(--duration-2) var(--ease-out)
    );
  }

  .cover-slide::scroll-marker:target-current {
    background-color: var(--accent);
    transform: if(media(prefers-reduced-motion: reduce): none; else: scale(1.25));
  }

  .cover-slide::scroll-marker:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  ::scroll-marker-group {
    display: flex;
    justify-content: center;
    gap: if(media(pointer: coarse): var(--space-1); else: var(--space-2));
    margin-top: var(--space-3);
  }
}
</style>
