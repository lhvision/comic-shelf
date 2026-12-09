<script setup lang="ts">
/**
 * @file GateView.vue
 * @description 纸间 · 全屏零残留门禁大门组件（Zero-DOM Gate View）。
 *
 * 核心架构：
 * 1. 作为 App.vue 的根级 v-else 视图，未通过验证前整个 App 骨架（顶栏、书架、阅读器）物理级 0 DOM 挂载；
 * 2. 编排门禁三态表单（GateSecretForm -> GateClaimForm -> GatePinForm）。
 */

import { useAuth } from '@/composables/useAuth'
import { useBrandIcon } from '@/composables/useBrandIcon'
import AmbientWatermark from '@/components/AmbientWatermark.vue'
import GateSecretForm from '@/components/gate/GateSecretForm.vue'
import GateClaimForm from '@/components/gate/GateClaimForm.vue'
import GatePinForm from '@/components/gate/GatePinForm.vue'

const { requiresClaim, requiresPin, username } = useAuth()
const { brandIcon } = useBrandIcon()
</script>

<template>
  <div
    class="gate-viewport fixed inset-0 z-gate grid overflow-y-auto overscroll-contain p-4 bg-paper-0 min-h-dvh"
    role="main"
    aria-labelledby="gate-title"
  >
    <AmbientWatermark variant="page" />
    <div
      class="gate-card relative isolate overflow-hidden w-[min(100%,27rem)] bg-paper-1 border border-line-strong rounded-3 p-fluid-6 shadow-3 flex flex-col gap-fluid-5"
    >
      <AmbientWatermark variant="modal" />

      <!-- Header Section -->
      <header class="relative z-base flex items-center gap-4">
        <div
          class="size-13 rounded-2 bg-paper-0 border border-line-strong grid place-items-center shrink-0 shadow-1 overflow-hidden"
        >
          <img
            class="size-[2.4rem] object-contain rounded-1"
            :src="brandIcon"
            alt=""
            aria-hidden="true"
          />
        </div>
        <div class="flex flex-col gap-0.5">
          <div
            class="flex items-center gap-2 font-mono text-caption text-ink-2 tracking-[0.08em] uppercase"
          >
            <strong class="font-display text-xs text-accent tracking-[0.04em]">纸间</strong>
            <span>Paper Room</span>
          </div>

          <template v-if="requiresClaim">
            <h1
              id="gate-title"
              class="font-display text-lg font-bold text-ink-0 m-0 tracking-[0.02em]"
            >
              认领借阅通行证
            </h1>
            <p class="text-xs text-ink-2 m-0 leading-snug">
              首次使用借阅证，请自设 4~6 位数字 PIN 码确立所有权
            </p>
          </template>

          <template v-else-if="requiresPin">
            <h1
              id="gate-title"
              class="font-display text-lg font-bold text-ink-0 m-0 tracking-[0.02em]"
            >
              读者借书证验证
            </h1>
            <p class="text-xs text-ink-2 m-0 leading-snug">
              已认领通行证（{{ username || '读者' }}），请输入您的个人 PIN 码
            </p>
          </template>

          <template v-else>
            <h1
              id="gate-title"
              class="font-display text-lg font-bold text-ink-0 m-0 tracking-[0.02em]"
            >
              阅览室通行门禁
            </h1>
            <p class="text-xs text-ink-2 m-0 leading-snug">
              私人收藏受口令保护，请输入通行口令以进入
            </p>
          </template>
        </div>
      </header>

      <!-- Three-Phase Form Orchestration -->
      <GateClaimForm v-if="requiresClaim" />
      <GatePinForm v-else-if="requiresPin" />
      <GateSecretForm v-else />

      <!-- Footer -->
      <footer
        class="relative z-base pt-3 border-t border-dashed border-line text-xs text-ink-2 text-center"
      >
        <span>防盗链与私有数据安全保护已就绪</span>
      </footer>
    </div>
  </div>
</template>

<style scoped>
/* safe center 对齐与 if(prefers-reduced-motion) 入场动画留在 scoped */
.gate-viewport {
  place-items: safe center;
}

.gate-card {
  animation: if(
    media(prefers-reduced-motion: reduce): none; else: gateReveal var(--duration-2) var(--ease-out);
  );
}

@keyframes gateReveal {
  from {
    transform: scale(0.96);
    opacity: 0;
  }
  to {
    transform: scale(1);
    opacity: 1;
  }
}
</style>
