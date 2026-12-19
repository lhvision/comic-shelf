<script setup lang="ts">
import { computed, ref } from 'vue'
import { useEventListener, useThrottleFn } from '@vueuse/core'
import { prefersReducedMotion } from '@/utils/is'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import AppTooltip from '@/components/AppTooltip.vue'

const props = withDefaults(
  defineProps<{
    /** 触发显示的滚动距离阈值（px） */
    threshold?: number
  }>(),
  {
    threshold: 400,
  },
)

/**
 * 手动节流而非 `useWindowScroll({ throttle })`：
 * VueUse 内部以 leading=false 包装滚动监听，单次滚动事件（如键盘 End、程序化 scrollTo）会被丢弃且不补发 trailing。
 */
const y = ref(typeof window !== 'undefined' ? window.scrollY : 0)
const syncScroll = useThrottleFn(() => {
  y.value = typeof window !== 'undefined' ? window.scrollY : 0
}, 120)
useEventListener(typeof window !== 'undefined' ? window : null, 'scroll', syncScroll, {
  passive: true,
})
const visible = computed(() => y.value > props.threshold)

function scrollToTop() {
  window.scrollTo({
    top: 0,
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  })

  // 无障碍焦点平滑转移，防止 v-if 销毁后焦点丢失至 body
  const mainTarget = document.querySelector('main') || document.querySelector('.app-main')
  if (mainTarget instanceof HTMLElement) {
    if (!mainTarget.hasAttribute('tabindex')) {
      mainTarget.setAttribute('tabindex', '-1')
    }
    mainTarget.focus({ preventScroll: true })
  }
}
</script>

<template>
  <Transition name="back-to-top">
    <!-- 纯容器包裹，避免 role="region" 滥用 Landmark 列表 -->
    <div v-if="visible" class="back-to-top">
      <AppTooltip tip="回到顶部" side="top" align="center">
        <AppButton
          shape="circle"
          variant="ghost"
          size="md"
          class="back-to-top-btn"
          aria-label="回到顶部"
          @click="scrollToTop"
        >
          <AppIcon name="arrow-up" size="lg" />
        </AppButton>
      </AppTooltip>
    </div>
  </Transition>
</template>

<style scoped>
.back-to-top {
  --_edge: if(media(width <= 680px): var(--space-4); else: var(--space-6));
  position: fixed;
  right: calc(var(--_edge) + env(safe-area-inset-right, 0px));
  bottom: calc(var(--_edge) + env(safe-area-inset-bottom, 0px));
  z-index: var(--z-back-to-top);
}

.back-to-top-btn {
  width: var(--control-md);
  height: var(--control-md);
  border-color: var(--line-strong);
  background: var(--paper-1);
  color: var(--ink-0);
  box-shadow: var(--shadow-2);
}

.back-to-top-btn:hover {
  transform: translateY(-2px);
  background: var(--paper-0);
  border-color: var(--accent);
  color: var(--accent);
  box-shadow: var(--shadow-3);
}

.back-to-top-btn:active {
  transform: translateY(0);
  box-shadow: var(--shadow-1);
}

/* 动效：上浮淡入淡出 */
.back-to-top-enter-active,
.back-to-top-leave-active {
  transition:
    opacity var(--duration-2) var(--ease-out),
    transform var(--duration-2) var(--ease-spring);
}

.back-to-top-enter-from,
.back-to-top-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

@media (prefers-reduced-motion: reduce) {
  .back-to-top-btn,
  .back-to-top-enter-active,
  .back-to-top-leave-active {
    transition: none;
  }
}
</style>
