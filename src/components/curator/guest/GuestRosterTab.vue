<script setup lang="ts">
/**
 * @file GuestRosterTab.vue
 * @description 访客簿现存名册面板。
 *
 * 核心功能：
 * - 模糊搜索（用户名、Token 掩码、已绑定设备名称/IP）；
 * - 状态胶囊筛选（全部、待激活、使用中、已满额、已失效）；
 * - 骨架/加载中、空状态与错误重试编排；
 * - 渲染 `GuestCard` 卡片列表。
 */

import { computed, ref } from 'vue'
import AppButton from '@/components/AppButton.vue'
import AppChip from '@/components/AppChip.vue'
import AppIcon from '@/components/AppIcon.vue'
import GuestCard from './GuestCard.vue'
import type { GuestPass } from '@/types'

/** 状态筛选胶囊选项键 */
type FilterKey = 'all' | 'pending' | 'active' | 'full' | 'disabled'

const props = defineProps<{
  /** 通行证全量列表 */
  passes: GuestPass[]
  /** 是否正在拉取名册中 */
  loading: boolean
  /** 拉取失败错误信息 */
  fetchError: string | null
}>()

const emit = defineEmits<{
  /** 触发刷新名册列表 */
  refresh: []
  /** 首张通行证印发引导跳转 */
  issueFirst: []
}>()

/** 当前激活的状态筛选键 */
const currentFilter = ref<FilterKey>('all')
/** 搜索过滤关键字 */
const searchQuery = ref('')

const FILTER_STATUSES: Record<
  Exclude<FilterKey, 'all'>,
  readonly GuestPass['activation_status'][]
> = {
  pending: ['pending'],
  active: ['active'],
  full: ['full'],
  disabled: ['disabled', 'expired'],
}

const FILTER_TAB_DEFS: readonly { key: FilterKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待激活' },
  { key: 'active', label: '使用中' },
  { key: 'full', label: '已满额' },
  { key: 'disabled', label: '已失效' },
]

const matchesFilter = (pass: GuestPass, key: Exclude<FilterKey, 'all'>): boolean =>
  FILTER_STATUSES[key].includes(pass.activation_status)

const filterTabs = computed(() =>
  FILTER_TAB_DEFS.map(({ key, label }) => ({
    key,
    label,
    count:
      key === 'all'
        ? props.passes.length
        : props.passes.filter((p) => matchesFilter(p, key)).length,
  })),
)

const filteredPasses = computed(() => {
  const filterKey = currentFilter.value
  let list =
    filterKey === 'all' ? props.passes : props.passes.filter((p) => matchesFilter(p, filterKey))

  const query = searchQuery.value.trim().toLowerCase()
  if (query) {
    list = list.filter((p) => p.username.toLowerCase().includes(query))
  }

  return list
})

function resetFilters() {
  currentFilter.value = 'all'
  searchQuery.value = ''
}
</script>

<template>
  <section
    id="tabpanel-roster"
    class="flex flex-col gap-3"
    role="tabpanel"
    aria-label="现存名册列表"
  >
    <div class="flex-between gap-2 px-1">
      <div class="flex items-center gap-2 shrink-0 whitespace-nowrap">
        <span class="text-caption text-ink-2">共登记 {{ passes.length }} 位访客</span>
      </div>
      <div class="flex items-center gap-2 max-sm:gap-1.5 max-sm:ml-auto">
        <div
          v-if="passes.length > 2"
          class="inline-flex items-center gap-1 px-2 h-8 bg-paper-1 border border-line rounded-pill text-ink-2 transition-colors focus-within:border-accent focus-within:bg-paper-0 focus-within:text-ink-0"
        >
          <AppIcon name="search" size="xs" />
          <input
            v-model="searchQuery"
            type="search"
            class="roster-search-input border-0 bg-transparent outline-none text-caption text-ink-0 min-w-[90px] max-sm:w-[90px] placeholder:text-ink-2"
            placeholder="搜索访客..."
            aria-label="搜索访客名称"
          />
        </div>
        <AppButton
          variant="text"
          size="xs"
          icon="refresh"
          class="refresh-btn shrink-0"
          title="重新获取最新名册数据"
          :loading="loading"
          @click="emit('refresh')"
        >
          刷新
        </AppButton>
      </div>
    </div>

    <!-- 状态快捷筛选胶囊 -->
    <div
      v-if="passes.length > 0"
      class="filter-bar scrollbar-none flex items-center gap-1.5 overflow-x-auto pt-0.5 px-1 pb-1"
      role="group"
      aria-label="名册激活状态筛选"
    >
      <AppChip
        v-for="flt in filterTabs"
        :key="flt.key"
        :pressed="currentFilter === flt.key"
        :count="flt.count"
        @click="currentFilter = flt.key"
      >
        {{ flt.label }}
      </AppChip>
    </div>

    <!-- 加载中 -->
    <div v-if="loading && passes.length === 0" class="state-panel">
      <AppIcon name="refresh" size="lg" class="spin-icon" />
      <p>正在翻阅名册…</p>
    </div>

    <!-- 接口异常 -->
    <div v-else-if="fetchError && passes.length === 0" class="state-panel error">
      <AppIcon name="info" size="lg" />
      <p>{{ fetchError }}</p>
      <AppButton variant="soft" size="md" @click="emit('refresh')">重新翻阅名册</AppButton>
    </div>

    <!-- 暂无名册（无数据） -->
    <div v-else-if="passes.length === 0" class="state-panel">
      <div class="empty-seal">暂无访客</div>
      <p class="text-caption text-ink-2 mb-2">尚未印发任何通行证，点击下方按钮即可派发。</p>
      <AppButton variant="primary" size="md" icon="plus" @click="emit('issueFirst')">
        <span>登记第一张通行证</span>
      </AppButton>
    </div>

    <!-- 筛选无结果 -->
    <div v-else-if="filteredPasses.length === 0" class="state-panel">
      <div class="empty-seal">无匹配通行证</div>
      <p class="text-caption text-ink-2 mb-2">当前筛选或搜索条件下暂无访客卡片。</p>
      <AppButton variant="secondary" size="sm" @click="resetFilters">
        <span>重置筛选并查看全部 {{ passes.length }} 位访客</span>
      </AppButton>
    </div>

    <!-- 借书卡名册卡片列表 -->
    <ul v-else class="list-none m-0 p-0 flex flex-col gap-3">
      <GuestCard v-for="item in filteredPasses" :key="item.id" :item="item" />
    </ul>
  </section>
</template>

<style scoped>
/* 状态占位（4 处复用） */
.state-panel {
  padding: var(--space-8) var(--space-4);
  text-align: center;
  color: var(--ink-2);
  font-size: var(--text-md);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
}

.state-panel.error {
  color: var(--accent);
}

/* 空态印章（2 处复用） */
.empty-seal {
  font-family: var(--font-display);
  font-size: var(--text-lg);
  color: var(--ink-2);
  border: 1px solid var(--line);
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius-1);
  background: var(--paper-1);
}

.spin-icon {
  animation: if(media(prefers-reduced-motion: reduce): none; else: spin 1s linear infinite);
}
</style>
