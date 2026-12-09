<script setup lang="ts">
/**
 * @file CoverParallaxModal.vue
 * @description 详情页封面按需「立体鉴赏」弹窗 —— 懒加载 `img-auto-parallax` Web Component，
 * 在支持的设备上实时估算单张封面景深并响应指针/陀螺仪视差。
 *
 * 架构边界：
 * - 零首屏开销：本组件由 CoverCarousel 通过 defineLazyModal 按需挂载，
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
    <div class="flex flex-col items-center gap-4">
      <div
        class="parallax-frame relative aspect-[3/4.15] rounded-2 overflow-hidden bg-paper-1 border border-line shadow-3"
        :aria-busy="status === 'loading'"
      >
        <img-auto-parallax
          v-if="canUseParallax && currentCover"
          :key="`${currentIndex}-${currentCover}-${retrySeed}`"
          class="parallax-media block w-full h-full object-cover"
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
          class="parallax-media block w-full h-full object-cover"
          :src="currentCover"
          :alt="`${title} 第 ${currentIndex + 1} 张封面`"
          decoding="async"
        />

        <div
          v-if="status === 'loading'"
          class="parallax-loading-pill absolute left-1/2 bottom-3 -translate-x-1/2 inline-flex items-center gap-1.5 py-1.5 px-3 rounded-pill bg-reader-scrim-strong border border-reader-line-strong text-reader-ink text-xs whitespace-nowrap pointer-events-none"
          aria-hidden="true"
        >
          <AppIcon name="refresh" size="xs" class="parallax-spinner" />
          <span>正在生成立体层次…</span>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-center gap-y-3 gap-x-fluid-5 w-full">
        <div v-if="covers.length > 1" class="inline-flex items-center gap-2">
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
          <span class="parallax-counter min-w-16 text-center text-xs tabular-nums text-ink-1">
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

      <p
        v-if="statusText"
        class="parallax-status m-0 text-xs text-ink-2 text-center leading-relaxed"
        role="status"
      >
        {{ statusText }}
      </p>
    </div>
  </Modal>
</template>

<style scoped>
/* 随视口高度与 3 / 4.15 纵横比联动的复合画框宽度留在 scoped */
.parallax-frame {
  width: min(100%, 22rem, calc(min(62dvh, 33rem) * 3 / 4.15));
}

.parallax-spinner {
  animation: if(media(prefers-reduced-motion: reduce): none; else: spin 1s linear infinite);
}
</style>
