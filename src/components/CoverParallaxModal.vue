<script setup lang="ts">
/**
 * @file CoverParallaxModal.vue
 * @description 详情页封面按需「立体鉴赏」弹窗 —— 懒加载 `img-auto-parallax` Web Component，
 * 在支持的设备上实时估算单张封面景深并响应指针/陀螺仪视差。
 *
 * 架构边界：
 * - 零首屏开销：本组件由 CoverCarousel 通过 defineAsyncComponent 按需挂载，
 *   且 `img-auto-parallax` 仅在弹窗开启且非减弱动效态时动态 import；
 * - 优雅降级与恢复：减弱动效/不支持/出错时平滑回退高清静态封面，出错支持显式重试与切页恢复；
 * - 零 CLS 控制栏与严谨比例：模式切换常驻禁用占位、画框在任意视口高度严格维持 3 / 4.15 比例。
 */
import { computed, ref, watch } from 'vue'
import { useEventListener, useMediaQuery } from '@vueuse/core'
import Modal from '@/components/Modal.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import SegmentedTabs, { type TabItem } from '@/components/SegmentedTabs.vue'
import { REDUCED_MOTION_QUERY } from '@/utils/is'
import { clamp } from '@/utils/math'

type ParallaxStatus = 'idle' | 'loading' | 'ready' | 'reduced-motion' | 'unsupported' | 'error'
type ParallaxViewMode = 'image' | 'depth'

const open = defineModel<boolean>('open', { default: false })

const props = withDefaults(
  defineProps<{
    covers: string[]
    title: string
    initialIndex?: number
  }>(),
  {
    initialIndex: 0,
  },
)

const reducedMotion = useMediaQuery(REDUCED_MOTION_QUERY)
const currentIndex = ref(0)
const status = ref<ParallaxStatus>('idle')
const viewMode = ref<ParallaxViewMode>('image')
const selectedModel = ref<'depth-anything' | 'fastdepth'>('depth-anything')
const elementDefined = ref(false)
const retrySeed = ref(0)
let initPromise: Promise<boolean> | null = null

const viewTabs: TabItem<ParallaxViewMode>[] = [
  { key: 'image', label: '立体视角' },
  { key: 'depth', label: '深度图' },
]

const currentCover = computed(() => props.covers[currentIndex.value] ?? props.covers[0] ?? '')
const canUseParallax = computed(
  () =>
    elementDefined.value &&
    !reducedMotion.value &&
    status.value !== 'unsupported' &&
    status.value !== 'error' &&
    status.value !== 'reduced-motion',
)
const showViewTabs = computed(
  () => !reducedMotion.value && status.value !== 'unsupported' && status.value !== 'reduced-motion',
)

const statusText = computed(() => {
  switch (status.value) {
    case 'loading':
      return '正在生成封面立体层次（首次开启将缓存轻量组件）…'
    case 'ready':
      return viewMode.value === 'depth'
        ? '当前展示估算的景深层次图（越亮越近）'
        : '移动指针或倾斜设备感受封面层次视差'
    case 'reduced-motion':
      return '已遵循系统减弱动效偏好，展示高清静态封面'
    case 'unsupported':
      return '当前浏览器环境暂不支持立体视差，已展示高清封面'
    case 'error':
      return '立体层次生成失败，可点击重试或继续浏览高清封面'
    default:
      return ''
  }
})

async function probeWebGpuAdapter(): Promise<{ hasAdapter: boolean; hasF16: boolean } | null> {
  if (typeof navigator === 'undefined') return null
  const gpu = (
    navigator as Navigator & {
      gpu?: {
        requestAdapter?: () => Promise<{ features?: { has: (name: string) => boolean } } | null>
      }
    }
  ).gpu
  if (!gpu?.requestAdapter) return null
  try {
    const adapter = await gpu.requestAdapter()
    return {
      hasAdapter: Boolean(adapter),
      hasF16: Boolean(adapter?.features?.has('shader-f16')),
    }
  } catch {
    return { hasAdapter: false, hasF16: false }
  }
}

async function ensureParallaxReady(): Promise<boolean> {
  if (reducedMotion.value) {
    status.value = 'reduced-motion'
    return false
  }
  status.value = 'loading'
  if (!initPromise) {
    initPromise = (async () => {
      const [{ hasWebGpu }] = await Promise.all([
        import('img-auto-parallax'),
        import('img-auto-parallax/define'),
      ])
      const apiAvailable = await hasWebGpu()
      if (!apiAvailable) return false

      // img-auto-parallax 的 hasWebGpu() 仅做同步特性存在性检测；若浏览器暴露 navigator.gpu 但
      // requestAdapter() 返回 null（如 Chrome 139-143 / 受限 Android GPU / 无硬件加速 VM），
      // 在此提前识别并平滑回落静态封面，同时复用同一次 adapter 探测 shader-f16 决定本地模型
      const probe = await probeWebGpuAdapter()
      if (probe && !probe.hasAdapter) {
        return false
      }
      // 默认 depth-anything 本地包依赖 shader-f16；不支持 f16 的 GPU 直接切换至本地打包的 fastdepth，
      // 避免底层回退请求外部 HuggingFace CDN，保持 0 外部网络依赖。
      selectedModel.value = probe?.hasF16 ? 'depth-anything' : 'fastdepth'
      elementDefined.value = true
      return true
    })()
  }
  try {
    const supported = await initPromise
    if (!open.value || reducedMotion.value) return false
    if (!supported) {
      status.value = 'unsupported'
      return false
    }
    return true
  } catch {
    initPromise = null
    if (open.value && !reducedMotion.value) {
      status.value = 'error'
    }
    return false
  }
}

watch(
  open,
  (isOpen) => {
    if (!isOpen) {
      status.value = 'idle'
      return
    }
    currentIndex.value = clamp(props.initialIndex, 0, Math.max(0, props.covers.length - 1))
    viewMode.value = 'image'
    void ensureParallaxReady()
  },
  { immediate: true },
)

watch(reducedMotion, (isReduced) => {
  if (!open.value) return
  if (isReduced) {
    status.value = 'reduced-motion'
  } else if (status.value === 'reduced-motion') {
    void ensureParallaxReady()
  }
})

function stepCover(delta: number) {
  if (props.covers.length <= 1) return
  const next = clamp(currentIndex.value + delta, 0, props.covers.length - 1)
  if (next === currentIndex.value) return
  currentIndex.value = next
  viewMode.value = 'image'
  if (!reducedMotion.value && status.value !== 'unsupported') {
    void ensureParallaxReady()
  }
}

function retryParallax() {
  retrySeed.value += 1
  void ensureParallaxReady()
}

// 休眠期 0 全局监听（红线 #115），且放行含修饰键的浏览器导航快捷键（红线 #99 / #110）
const keydownTarget = computed(() =>
  open.value && props.covers.length > 1 && typeof window !== 'undefined' ? window : null,
)
useEventListener(keydownTarget, 'keydown', (event: KeyboardEvent) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (event.target instanceof Element && event.target.closest('[role="tablist"]')) return
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    stepCover(-1)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    stepCover(1)
  }
})

function onParallaxReady() {
  if (!open.value || reducedMotion.value) return
  status.value = 'ready'
}

function onParallaxError(event: Event) {
  if (!open.value || reducedMotion.value) return
  const detail = (event as CustomEvent<{ state?: 'unsupported' | 'error' }>).detail
  status.value = detail?.state === 'unsupported' ? 'unsupported' : 'error'
}
</script>

<template>
  <Modal v-model:open="open" title="封面立体鉴赏" size="md" :watermark="false">
    <div class="parallax-dialog">
      <div class="parallax-frame" :aria-busy="status === 'loading'">
        <img-auto-parallax
          v-if="canUseParallax && currentCover"
          :key="`${currentIndex}-${currentCover}-${retrySeed}`"
          class="parallax-media"
          :src="currentCover"
          :alt="`${title} 第 ${currentIndex + 1} 张封面`"
          :model="selectedModel"
          :view="viewMode"
          cache-model="cache-api"
          cache-depth-map="session"
          strength="0.035"
          focus-blur="0.2"
          focus-blur-on="hover"
          idle="none"
          @parallax-ready="onParallaxReady"
          @parallax-error="onParallaxError"
        />
        <img
          v-else-if="currentCover"
          class="parallax-media"
          :src="currentCover"
          :alt="`${title} 第 ${currentIndex + 1} 张封面`"
          decoding="async"
        />

        <div v-if="status === 'loading'" class="parallax-loading-pill" aria-hidden="true">
          <AppIcon name="refresh" size="xs" class="parallax-spinner" />
          <span>正在生成立体层次…</span>
        </div>
      </div>

      <div class="parallax-controls">
        <div v-if="covers.length > 1" class="parallax-pager">
          <AppButton
            shape="circle"
            variant="ghost"
            size="sm"
            icon="arrow-left"
            :disabled="currentIndex <= 0"
            aria-label="上一张封面"
            title="上一张封面 (←)"
            @click="stepCover(-1)"
          />
          <span class="parallax-counter">
            {{ String(currentIndex + 1).padStart(2, '0') }} /
            {{ String(covers.length).padStart(2, '0') }}
          </span>
          <AppButton
            shape="circle"
            variant="ghost"
            size="sm"
            icon="arrow-right"
            :disabled="currentIndex >= covers.length - 1"
            aria-label="下一张封面"
            title="下一张封面 (→)"
            @click="stepCover(1)"
          />
        </div>

        <SegmentedTabs
          v-if="showViewTabs"
          v-model="viewMode"
          :items="viewTabs"
          size="sm"
          :disabled="status !== 'ready'"
          aria-label="立体鉴赏显示模式"
        />

        <AppButton
          v-if="status === 'error'"
          variant="soft"
          size="sm"
          icon="refresh"
          @click="retryParallax"
        >
          重试立体鉴赏
        </AppButton>
      </div>

      <p v-if="statusText" class="parallax-status" role="status">
        {{ statusText }}
      </p>
    </div>
  </Modal>
</template>

<style scoped>
.parallax-dialog {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
}

.parallax-frame {
  position: relative;
  width: min(100%, 22rem, calc(min(62dvh, 33rem) * 3 / 4.15));
  aspect-ratio: 3 / 4.15;
  border-radius: var(--radius-2);
  overflow: hidden;
  background: var(--paper-1);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-3);
}

.parallax-media {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.parallax-loading-pill {
  position: absolute;
  left: 50%;
  bottom: var(--space-3);
  translate: -50% 0;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  padding: var(--space-1-5) var(--space-3);
  border-radius: var(--radius-pill);
  background: var(--reader-scrim-strong);
  border: 1px solid var(--reader-line-strong);
  color: var(--reader-ink);
  font-size: var(--text-xs);
  white-space: nowrap;
  pointer-events: none;
}

.parallax-spinner {
  animation: if(media(prefers-reduced-motion: reduce): none; else: spin 1s linear infinite);
}

.parallax-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--space-3) var(--space-5);
  width: 100%;
}

.parallax-pager {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.parallax-counter {
  min-width: 4rem;
  text-align: center;
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  color: var(--ink-1);
}

.parallax-status {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--ink-2);
  text-align: center;
  line-height: var(--leading-relaxed);
}
</style>
