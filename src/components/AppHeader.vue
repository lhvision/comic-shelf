<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, useTemplateRef } from 'vue'
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router'
import { useIntersectionObserver } from '@vueuse/core'
import { api, DEFAULT_PROVIDERS, onAuthSuccess } from '@/api/client'
import { useAuth } from '@/composables/useAuth'
import { useBrandIcon } from '@/composables/useBrandIcon'
import AppIcon from '@/components/AppIcon.vue'
import AppButton from '@/components/AppButton.vue'
import AppPopover from '@/components/AppPopover.vue'
import StoragePopover from '@/components/StoragePopover.vue'
import ReaderPassPopover from '@/components/ReaderPassPopover.vue'
import { useGuestPasses } from '@/composables/useGuestPasses'
import { prefersReducedMotion } from '@/utils/is'

const GuestModal = defineAsyncComponent(() => import('@/components/curator/GuestModal.vue'))
import { useShelfState } from '@/composables/useShelfState'
import type { ProviderInfo } from '@/types'

interface NavItem {
  key: string
  to: RouteLocationRaw
  label: string
  index?: string
  sourceKey?: string
}

const route = useRoute()
const router = useRouter()
const providers = ref<ProviderInfo[]>(DEFAULT_PROVIDERS)
const { authRequired, isGuest, canWrite, logout, isDirectPass } = useAuth()
const { brandIcon } = useBrandIcon()
const { openModal: openGuestModal } = useGuestPasses()
const guestModalEverOpened = ref(false)
const curatorMenuOpen = ref(false)
const curatorLoggingOut = ref(false)

function handleOpenGuestModal() {
  guestModalEverOpened.value = true
  openGuestModal()
}

async function handleCuratorLogout() {
  if (curatorLoggingOut.value) return
  curatorLoggingOut.value = true
  try {
    await logout()
  } catch {
    // logout() 已在 finally 中清空本地会话并提示，远端注销失败无需再上抛
  } finally {
    curatorMenuOpen.value = false
    curatorLoggingOut.value = false
  }
}
const { resetAllShelfState } = useShelfState()

// 零重排（Zero-Reflow）滚动边缘感知：基于原生 IntersectionObserver 哨兵架构
// 彻底废除 useScroll 引起的初始几何重排（消除 57ms Forced Reflow）
const navScrollEl = useTemplateRef<HTMLElement>('navScrollEl')
const sentinelStartEl = useTemplateRef<HTMLElement>('sentinelStartEl')
const sentinelEndEl = useTemplateRef<HTMLElement>('sentinelEndEl')

const isStartVisible = ref(true)
const isEndVisible = ref(true)

useIntersectionObserver(
  sentinelStartEl,
  ([entry]) => {
    isStartVisible.value = Boolean(entry?.isIntersecting)
  },
  { root: navScrollEl, threshold: 0.1 },
)

useIntersectionObserver(
  sentinelEndEl,
  ([entry]) => {
    isEndVisible.value = Boolean(entry?.isIntersecting)
  },
  { root: navScrollEl, threshold: 0.1 },
)

const hasScrollLeft = computed(() => !isStartVisible.value)
const hasScrollRight = computed(() => !isEndVisible.value)

const navItems = computed<NavItem[]>(() => {
  const items: NavItem[] = [
    { key: 'all', to: '/', label: '全部' },
    ...providers.value.map((provider, index) => ({
      key: `source:${provider.key}`,
      to: { path: '/', query: { source: provider.key } },
      label: provider.short_label || provider.label,
      index: String(index + 1).padStart(2, '0'),
      sourceKey: provider.key,
    })),
  ]
  if (canWrite.value) {
    items.push({
      key: 'discovery',
      to: '/discovery',
      label: '发现',
      index: '精选',
    })
  }
  return items
})

function isActive(item: NavItem) {
  if (item.key === 'discovery') {
    return route.path === '/discovery'
  }
  if (route.path !== '/') return false
  if (!item.sourceKey) return route.query.source === undefined
  return route.query.source === item.sourceKey
}

function goLibrary() {
  if (isDirectPass.value) return
  resetAllShelfState()
  if (route.path === '/' && !route.query.source) {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  } else {
    void router.push('/')
  }
}

function onNavClick(item: NavItem) {
  if (item.key !== 'discovery') {
    resetAllShelfState()
    if (isActive(item)) {
      window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
    }
  }
}

async function fetchProviders() {
  if (isDirectPass.value) return
  try {
    providers.value = await api.providers()
  } catch {
    // Fall back to the embedded default so navigation still works offline.
    providers.value = DEFAULT_PROVIDERS
  }
}

onMounted(fetchProviders)
onAuthSuccess(fetchProviders)
</script>

<template>
  <header class="site-header">
    <div class="header-left">
      <button
        v-if="!isDirectPass"
        class="brand touch-target"
        type="button"
        @click="goLibrary"
        aria-label="回到全部藏书"
      >
        <img class="brand-mark" :src="brandIcon" alt="" aria-hidden="true" />
        <span>
          <strong>纸间</strong>
          <small>Paper Room</small>
        </span>
      </button>

      <div v-else class="brand brand--sandbox" aria-label="纸间 · 单本沙箱">
        <img class="brand-mark" :src="brandIcon" alt="" aria-hidden="true" />
        <span>
          <strong>纸间</strong>
          <small>Paper Room · 沙箱</small>
        </span>
      </div>

      <nav
        v-if="!isDirectPass"
        ref="navScrollEl"
        class="site-nav scrollbar-none"
        :class="{
          'has-scroll-left': hasScrollLeft,
          'has-scroll-right': hasScrollRight,
        }"
        aria-label="来源导航"
      >
        <span
          ref="sentinelStartEl"
          class="nav-scroll-sentinel nav-scroll-sentinel--start"
          aria-hidden="true"
        />
        <RouterLink
          v-for="item in navItems"
          :key="item.key"
          :to="item.to"
          :class="{ active: isActive(item) }"
          :aria-current="isActive(item) ? 'page' : undefined"
          @click="onNavClick(item)"
        >
          <span v-if="item.index" class="nav-index" aria-hidden="true">{{ item.index }}</span>
          <span class="nav-label">{{ item.label }}</span>
        </RouterLink>
        <span
          ref="sentinelEndEl"
          class="nav-scroll-sentinel nav-scroll-sentinel--end"
          aria-hidden="true"
        />
      </nav>
    </div>

    <div class="header-right">
      <StoragePopover v-if="!isDirectPass" />
      <button
        v-if="canWrite"
        type="button"
        class="header-badge-btn touch-target guest-roster-btn"
        title="打开访客簿，管理与印发专属通行证"
        aria-label="打开访客簿"
        @click="handleOpenGuestModal"
      >
        <AppIcon name="users" size="xs" :stroke-width="1.8" />
        <span class="header-badge-btn__label guest-roster-label">访客簿</span>
      </button>

      <!-- 访客借阅凭证卡（仅持证访客可见，零馆长痕迹） -->
      <ReaderPassPopover v-if="authRequired && isGuest" />

      <!-- 馆长管理态（仅馆长可见，点击展开防误触会话浮层后再确认退出登录） -->
      <AppPopover
        v-else-if="authRequired && canWrite"
        v-model:open="curatorMenuOpen"
        side="bottom"
        align="end"
        arrow
        width="16.5rem"
        role="dialog"
        aria-label="馆长会话"
      >
        <template #default="{ open, targetId }">
          <button
            type="button"
            class="header-badge-btn touch-target auth-badge-btn curator"
            title="馆长已入座（点击查看会话或退出登录）"
            aria-label="馆长已入座，点击展开会话菜单"
            :aria-expanded="open"
            :aria-controls="targetId"
            :commandfor="targetId"
            command="toggle-popover"
            aria-haspopup="dialog"
          >
            <AppIcon name="unlock" size="xs" :stroke-width="2" />
            <span class="header-badge-btn__label auth-label">馆长已入座</span>
          </button>
        </template>

        <template #content>
          <div class="curator-session-card">
            <div class="curator-session-head">
              <strong class="curator-session-title">馆长已入座</strong>
              <p class="curator-session-desc">当前拥有书库收录、重新装订与访客簿管理权限。</p>
            </div>
            <AppButton
              variant="danger"
              size="sm"
              block
              icon="logout"
              :loading="curatorLoggingOut"
              @click="handleCuratorLogout"
            >
              退出登录
            </AppButton>
          </div>
        </template>
      </AppPopover>
    </div>
    <GuestModal v-if="canWrite && guestModalEverOpened" />
  </header>
</template>

<style scoped>
.site-header {
  position: sticky;
  top: 0;
  z-index: var(--z-header);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  min-height: var(--header-h);
  padding: 0 var(--page-pad);
  border-bottom: 1px solid var(--line);
  background: --mix(var(--paper-0), 84%);
  backdrop-filter: blur(12px);
  contain: layout style;
  isolation: isolate;
  transform: translateZ(0);
}

.header-left {
  display: flex;
  align-items: center;
  gap: var(--space-6);
  min-width: 0;
  flex: 1;
}

.brand {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--space-2-5);
  padding: 0;
  background: transparent;
  color: var(--ink-0);
  text-align: left;
  flex-shrink: 0;
}

.brand-mark {
  width: 2.25rem;
  height: 2.25rem;
  object-fit: contain;
  border-radius: var(--radius-2);
  background: --mix(var(--ink-0), 6%);
  transition: if(
    media(prefers-reduced-motion: reduce): none; else: rotate var(--duration-2) var(--ease-spring)
  );
  flex-shrink: 0;
}

.brand:hover .brand-mark {
  rotate: if(media(prefers-reduced-motion: reduce): none; else: -6deg);
}

.brand--sandbox {
  cursor: default;
  user-select: none;
}

.brand--sandbox:hover .brand-mark {
  rotate: none;
}

.brand strong {
  display: block;
  font-family: var(--font-display);
  font-size: var(--text-md);
  line-height: 1.1;
  letter-spacing: 0.08em;
  white-space: nowrap;
}

.brand small {
  font-family: var(--font-mono);
  font-size: var(--text-caption);
  letter-spacing: 0.14em;
  color: var(--ink-2);
  text-transform: uppercase;
  white-space: nowrap;
}

.site-nav {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--space-4);
  align-self: stretch;
  min-width: 0;
  overflow-x: auto;
  padding: 0 var(--space-2);
  /* 优雅的纸卷渐变边缘羽化遮罩，感知与引导横向滑动手势 */
  mask-image: linear-gradient(
    to right,
    transparent 0,
    black var(--mask-left, 0px),
    black calc(100% - var(--mask-right, 0px)),
    transparent 100%
  );
  transition:
    --mask-left var(--duration-2) var(--ease-out),
    --mask-right var(--duration-2) var(--ease-out);
}

.site-nav.has-scroll-left {
  --mask-left: 1.25rem;
}

.site-nav.has-scroll-right {
  --mask-right: 1.5rem;
}

.nav-scroll-sentinel {
  display: inline-block;
  width: 1px;
  min-width: 1px;
  height: 1px;
  flex-shrink: 0;
  pointer-events: none;
  opacity: 0;
}

.nav-scroll-sentinel--start {
  /* 抵消 flex gap 与自身 1px 宽度，确保首个导航链接与内边距边缘完全精准贴合 */
  margin-right: calc(-1 * var(--space-4) - 1px);
}

.nav-scroll-sentinel--end {
  /* 抵消 flex gap 与自身 1px 宽度，确保末尾导航链接与内边距边缘完全精准贴合 */
  margin-left: calc(-1 * var(--space-4) - 1px);
}

.site-nav a {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: if(media(pointer: coarse): center; else: flex-start);
  min-width: if(media(pointer: coarse): var(--target-size); else: auto);
  gap: var(--space-1-5);
  font-size: var(--text-sm);
  color: var(--ink-1);
  transition: color var(--duration-1) var(--ease-out);
  white-space: nowrap;
  flex-shrink: 0;
  height: 100%;
  padding: 0 var(--space-1);
}

.site-nav a::after {
  content: '';
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 2px;
  background: var(--accent);
  transform: scaleX(0);
  transform-origin: right;
  transition: if(
    media(prefers-reduced-motion: reduce): none; else: transform var(--duration-2) var(--ease-out)
  );
}

.site-nav a:hover,
.site-nav a.active {
  color: var(--ink-0);
}

.site-nav a.active::after {
  transform: scaleX(1);
  transform-origin: left;
}

.nav-index {
  font-family: var(--font-mono);
  font-size: var(--text-caption);
  color: var(--ink-2);
  line-height: 1;
}

.nav-label {
  white-space: nowrap;
}

.header-right {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  justify-content: flex-end;
  flex-shrink: 0;
}

.guest-roster-btn:hover {
  background-color: var(--paper-2);
  border-color: var(--accent);
  color: var(--accent);
}

.auth-badge-btn.curator {
  color: var(--accent-strong);
  border-color: --mix(var(--accent), 30%, var(--line));
  background-color: var(--accent-soft);
}

.auth-badge-btn.curator:hover {
  background-color: --mix(var(--accent), 22%, var(--paper-0));
}

.curator-session-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3);
}

.curator-session-head {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.curator-session-title {
  font-family: var(--font-display);
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--ink-0);
}

.curator-session-desc {
  margin: 0;
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-2);
}

@media (max-width: 960px) {
  .site-header,
  .header-left {
    gap: var(--space-3);
  }

  .site-nav {
    gap: var(--space-2-5);
  }

  .header-right {
    gap: var(--space-2);
  }

  .guest-roster-label,
  .auth-label {
    display: none;
  }

  .guest-roster-btn,
  .auth-badge-btn {
    width: var(--control-sm);
    height: var(--control-sm);
    min-width: var(--control-sm);
    min-height: var(--control-sm);
    padding: 0;
    justify-content: center;
  }
}

@media (max-width: 680px) {
  .site-header {
    gap: var(--space-2);
    padding: 0 var(--space-3);
  }

  .header-left {
    gap: var(--space-2);
  }

  .header-right {
    gap: var(--space-2);
  }

  .site-nav {
    gap: var(--space-2);
    padding: 0 var(--space-1);
  }

  .site-nav a {
    font-size: var(--text-xs);
    gap: var(--space-1);
  }

  .brand small {
    display: none;
  }

  .brand-mark {
    width: 2rem;
    height: 2rem;
  }
}
</style>
