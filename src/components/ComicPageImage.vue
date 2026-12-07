<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, useTemplateRef, watch } from 'vue'
import { useTimeoutFn } from '@vueuse/core'
import { useOfflineSync } from '@/composables/useOfflineSync'
import ReaderLoadingState from '@/components/reader/ReaderLoadingState.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'

const BASE_RETRY_DELAY_MS = 1200

const props = withDefaults(
  defineProps<{
    src: string
    alt: string
    /** 网络抓取优先级：当前活跃页 `'high'`（eager + high），邻近预热 `'default'`（eager），其余省略（lazy） */
    priority?: 'high' | 'default' | 'low'
    /** 后端已知的自然像素宽度（用于加载前预留真实宽高比） */
    width?: number
    /** 后端已知的自然像素高度（用于加载前预留真实宽高比） */
    height?: number
    loadingVariant?: number | string
  }>(),
  {
    priority: undefined,
    width: undefined,
    height: undefined,
    loadingVariant: undefined,
  },
)

const imageEl = useTemplateRef<HTMLImageElement>('imageEl')
const loading = ref(true)
const failed = ref(false)
const retryKey = ref(0)
const autoRetryCount = ref(0)
const maxAutoRetries = 3
const retryDelay = ref(BASE_RETRY_DELAY_MS)
const naturalDimensions = ref<{ w: number; h: number } | null>(null)

const { isOnline } = useOfflineSync()

let loadGeneration = 0
let decodingGeneration = -1

const { start: startAutoRetry, stop: stopAutoRetry } = useTimeoutFn(
  () => {
    loadGeneration += 1
    hasEmittedReady = false
    retryKey.value += 1
  },
  retryDelay,
  { immediate: false },
)

const displaySrc = computed(() => {
  if (retryKey.value === 0) return props.src
  const sep = props.src.includes('?') ? '&' : '?'
  return `${props.src}${sep}retry=${retryKey.value}`
})

const imgLoading = computed<'eager' | 'lazy'>(() =>
  props.priority === 'high' || props.priority === 'default' || retryKey.value > 0
    ? 'eager'
    : 'lazy',
)

const imgFetchPriority = computed<'high' | 'low' | undefined>(() => {
  if (retryKey.value > 0 || props.priority === 'high') return 'high'
  if (props.priority === 'low') return 'low'
  return undefined
})

const intrinsicWidth = computed(() =>
  props.width && Number.isFinite(props.width) && props.width > 0 ? props.width : undefined,
)
const intrinsicHeight = computed(() =>
  props.height && Number.isFinite(props.height) && props.height > 0 ? props.height : undefined,
)

const resolvedDimensions = computed<{ w: number; h: number } | null>(() => {
  if (naturalDimensions.value) return naturalDimensions.value
  if (intrinsicWidth.value && intrinsicHeight.value) {
    return { w: intrinsicWidth.value, h: intrinsicHeight.value }
  }
  return null
})

const resolvedRatio = computed<string | null>(() => {
  const dims = resolvedDimensions.value
  return dims ? `${dims.w} / ${dims.h}` : null
})

const containerStyle = computed<Record<string, string> | undefined>(() => {
  const dims = resolvedDimensions.value
  if (!dims) return undefined
  return {
    '--page-ratio': `${dims.w} / ${dims.h}`,
    '--page-ratio-num': String(Number((dims.w / dims.h).toFixed(6))),
    '--page-w': `${dims.w}px`,
  }
})

const emit = defineEmits<{
  ready: [ratio?: string | null]
}>()

let hasEmittedReady = false

function updateImageRatio() {
  const img = imageEl.value
  if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
    naturalDimensions.value = { w: img.naturalWidth, h: img.naturalHeight }
  }
}

function finalizeReady(generation: number) {
  if (generation !== loadGeneration) return
  decodingGeneration = generation
  updateImageRatio()
  stopAutoRetry()
  autoRetryCount.value = 0
  loading.value = false
  failed.value = false
  if (!hasEmittedReady) {
    hasEmittedReady = true
    const dims = naturalDimensions.value
    emit('ready', dims ? `${dims.w} / ${dims.h}` : null)
  }
}

async function decodeAndFinalize(img: HTMLImageElement | null) {
  const gen = loadGeneration
  if (decodingGeneration === gen) return
  decodingGeneration = gen
  stopAutoRetry()
  if (img && typeof img.decode === 'function') {
    try {
      await img.decode()
    } catch {
      // 容错：部分浏览器在缓存命中或异常格式下 reject decode()，仍允许按已加载画页揭示
    }
  }
  finalizeReady(gen)
}

function checkReadyState() {
  const img = imageEl.value
  if (!img || !img.complete) return
  if (img.naturalWidth > 0) {
    // 已在浏览器内存缓存并完成解码时同步揭示，避免多等一拍异步 decode() 引发加载闪烁
    finalizeReady(loadGeneration)
  } else {
    handleError()
  }
}

function onLoad() {
  stopAutoRetry()
  void decodeAndFinalize(imageEl.value)
}

function handleError() {
  // 离线断网时快速失败，不作无谓退避重试，直接展示缺页纸印
  if (!isOnline.value) {
    stopAutoRetry()
    loading.value = false
    failed.value = true
    return
  }

  if (autoRetryCount.value < maxAutoRetries) {
    autoRetryCount.value += 1
    // 递增退避延迟：1.2s、2.4s、3.6s（留足后端令牌桶以 3/s 速率回充配额的时间）
    retryDelay.value = autoRetryCount.value * BASE_RETRY_DELAY_MS
    loading.value = true
    failed.value = false
    startAutoRetry()
  } else {
    loading.value = false
    failed.value = true
  }
}

function onError() {
  handleError()
}

function retry() {
  loadGeneration += 1
  stopAutoRetry()
  autoRetryCount.value = 0
  hasEmittedReady = false
  retryKey.value += 1
  loading.value = true
  failed.value = false
}

onMounted(checkReadyState)

onScopeDispose(() => {
  loadGeneration += 1
})

watch(
  () => props.src,
  () => {
    loadGeneration += 1
    naturalDimensions.value = null
    stopAutoRetry()
    autoRetryCount.value = 0
    hasEmittedReady = false
    retryKey.value = 0
    loading.value = true
    failed.value = false
    void nextTick(checkReadyState)
  },
)

// 网络重获连接时，自动对先前因离线加载失败的图片执行重载，兑现「联网后将自动载入」体验承诺
watch(isOnline, (online, wasOnline) => {
  if (online && wasOnline === false && failed.value) {
    retry()
  }
})
</script>

<template>
  <div
    class="comic-page-image"
    :data-state="loading ? 'loading' : failed ? 'error' : 'ready'"
    :data-has-ratio="resolvedRatio ? 'true' : undefined"
    :style="containerStyle"
  >
    <div
      class="comic-page-img-frame"
      :style="resolvedRatio ? { aspectRatio: resolvedRatio } : undefined"
    >
      <img
        ref="imageEl"
        class="comic-page-img"
        :src="displaySrc"
        :alt="alt"
        :width="intrinsicWidth"
        :height="intrinsicHeight"
        :loading="imgLoading"
        :fetchpriority="imgFetchPriority"
        decoding="async"
        draggable="false"
        @load="onLoad"
        @error="onError"
      />

      <slot :ready="!loading && !failed" />
    </div>

    <ReaderLoadingState
      v-if="loading"
      class="page-loading-wrapper"
      :variant="loadingVariant"
      full-frame
    />

    <div v-else-if="failed" class="page-error" :class="{ 'is-offline': !isOnline }" role="alert">
      <template v-if="!isOnline">
        <span class="offline-stamp">
          <AppIcon name="archive" size="xs" />
          <span>〔 画页未离线缓存 〕</span>
        </span>
        <span class="offline-sub">联网后将自动载入</span>
      </template>
      <template v-else>
        <span>图片加载失败</span>
        <AppButton variant="ghost" theme="reader" size="xs" type="button" @click="retry">
          重试
        </AppButton>
      </template>
    </div>
  </div>
</template>

<style scoped>
.comic-page-image {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 0;
  contain: layout style;
}

.comic-page-img-frame {
  position: relative;
  display: block;
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  aspect-ratio: var(--page-ratio, var(--quiescent-ratio));
}

.comic-page-image[data-state='loading'],
.comic-page-image[data-state='error'] {
  width: 100%;
  min-height: clamp(16rem, 55dvh, 48rem);
  aspect-ratio: var(--page-ratio, var(--quiescent-ratio, 0.72));
}

.comic-page-image[data-state='loading'][data-has-ratio='true'] {
  min-height: 0;
}

.comic-page-img {
  display: block;
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: 100%;
  opacity: 0;
  transition: opacity var(--duration-2) var(--ease-out);
  -webkit-user-select: none;
  user-select: none;
  -webkit-user-drag: none;
  -webkit-touch-callout: none;
}

.comic-page-image[data-state='ready'] .comic-page-img,
.comic-page-image[data-state='error'] .comic-page-img {
  opacity: 1;
}

/* 延迟 120ms 才淡入加载卡片：消除本地/PiP 缓存画页 10~60ms 命中时的「正在装订书页」闪烁，慢速网络画页照常展示 */
.page-loading-wrapper {
  position: absolute;
  inset: 0;
  z-index: 3;
  contain: layout style;
  opacity: 0;
  /* animation-name 独立声明，确保 Vue scoped CSS 正确重写 @keyframes 哈希（避免 animation: if(...) 仅重写首分支） */
  animation-name: page-loading-reveal;
  animation-duration: if(media(prefers-reduced-motion: reduce): 1ms; else: var(--duration-1));
  animation-timing-function: if(
    media(prefers-reduced-motion: reduce): linear; else: var(--ease-out)
  );
  animation-delay: 120ms;
  animation-fill-mode: forwards;
}

@keyframes page-loading-reveal {
  to {
    opacity: 1;
  }
}

.page-error {
  position: absolute;
  top: 50%;
  left: 50%;
  translate: -50% -50%;
  display: grid;
  justify-items: center;
  gap: var(--space-2);
  color: var(--reader-muted);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  text-align: center;
  padding: var(--space-4);
  border-radius: var(--radius-2);
  background: --mix(var(--reader-bg), 85%);
}

.page-error.is-offline {
  border: 1px dashed var(--reader-line);
  padding: var(--space-6) var(--space-8);
}

.offline-stamp {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  color: var(--accent);
  font-weight: 600;
  letter-spacing: 0.05em;
}

.offline-sub {
  color: var(--reader-muted);
  font-size: var(--text-xs);
}

.page-error button {
  padding: var(--space-1-5) var(--space-2-5);
  border: 1px solid var(--reader-line);
  border-radius: var(--radius-1);
  background: var(--reader-surface);
  color: inherit;
  cursor: pointer;
  transition: background-color var(--duration-1) var(--ease-out);
}

.page-error button:hover {
  background: var(--reader-surface-hover);
}
</style>
