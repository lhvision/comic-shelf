<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AppHeader from '@/components/AppHeader.vue'
import ToastStack from '@/components/ToastStack.vue'
import UpdateBanner from '@/components/UpdateBanner.vue'
import AmbientWatermark from '@/components/AmbientWatermark.vue'
import BackToTop from '@/components/BackToTop.vue'
import { normalizeSessionIdentity, useAuth } from '@/composables/useAuth'
import { useBrandIcon } from '@/composables/useBrandIcon'
import { useOfflineSync } from '@/composables/useOfflineSync'

const GateView = defineAsyncComponent(() => import('@/components/GateView.vue'))

const route = useRoute()
const { authRequired, authenticated, role, userId, ensureAuthReady } = useAuth()
const { syncFavicon } = useBrandIcon()
useOfflineSync()

const sessionKey = computed(() =>
  normalizeSessionIdentity(authenticated.value, role.value, userId.value),
)

// 冷启动直达阅读器时延后挂载 AppHeader（避免未离场即触发 /api/providers 与存储配额估算）；
// 首次离开阅读器挂载后即用 v-show 保活，身份切换时随 sessionKey 同步复位。
const headerMounted = ref(false)
watch(
  [() => route.name, sessionKey],
  ([name, currentSession], prev) => {
    if (prev && prev[1] !== currentSession) {
      headerMounted.value = Boolean(name) && name !== 'reader'
      return
    }
    if (name && name !== 'reader') {
      headerMounted.value = true
    }
  },
  { immediate: true },
)

onMounted(async () => {
  syncFavicon()
  await ensureAuthReady()
})
</script>

<template>
  <div
    v-if="!authRequired || authenticated"
    :key="sessionKey"
    class="app-frame"
    :data-reader="route.name === 'reader'"
  >
    <AmbientWatermark v-if="route.name && route.name !== 'reader'" variant="page" />
    <AppHeader v-if="headerMounted" v-show="route.name !== 'reader'" />
    <main class="app-main">
      <RouterView />
    </main>
    <BackToTop v-if="route.name && route.name !== 'reader'" />
    <ToastStack />
    <UpdateBanner />
  </div>

  <GateView v-else />
</template>

<style scoped>
.app-frame {
  min-height: 100dvh;
}

.app-frame[data-reader='true'] .app-main {
  min-height: 100dvh;
}
</style>
