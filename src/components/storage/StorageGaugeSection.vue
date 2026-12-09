<script setup lang="ts">
/**
 * @file StorageGaugeSection.vue
 * @description 存储容量平直标尺与资产分项账单展示区组件。
 *
 * 核心功能：
 * - 3px 平直刻度槽进度指示器与使用百分比；
 * - 核心应用资产（代码/字体/底色） vs 漫画画页缓存分项账单；
 * - 安全边界说明注脚。
 */

import AppIcon from '@/components/AppIcon.vue'
import AppProgressBar from '@/components/AppProgressBar.vue'
import { MANGA_COVER_MAX_BUDGET } from '@/composables/useOfflineStorage'

defineProps<{
  /** 浏览器提供的总配额字节数（为 0 表示未知） */
  quota: number
  /** 格式化后的总配额字符串（如 "120.0 GB"） */
  quotaFormatted: string
  /** 已使用百分比数值（0 ~ 100） */
  percentage: number
  /** 书库封面离线预算百分比数值（0 ~ 100） */
  budgetPercentage?: number
  /** 格式化后的应用核心资源占用大小 */
  coreAssetBytesFormatted: string
  /** 离线缓存的书库封面数 */
  mangaCoverCount: number
  /** 格式化后的漫画画页占用大小 */
  mangaImageBytesFormatted: string
  /** 客户端运行环境状态 */
  environmentStatus?: 'ready' | 'insecure_http' | 'unsupported'
}>()
</script>

<template>
  <div>
    <!-- 存储容量平直标尺（基于书库封面离线预算） -->
    <section class="storage-gauge flex flex-col gap-1.5" aria-label="书库封面离线预算">
      <div class="flex items-baseline justify-between text-xs">
        <span class="text-ink-1">书库封面离线预算</span>
        <span class="font-mono">
          <strong class="text-ink-0 font-semibold">{{ mangaCoverCount.toLocaleString() }}</strong>
          <small class="text-ink-2">
            / {{ MANGA_COVER_MAX_BUDGET.toLocaleString() }} 张上限 ({{
              mangaImageBytesFormatted
            }})</small
          >
        </span>
      </div>

      <AppProgressBar
        :value="budgetPercentage ?? percentage"
        :max="100"
        variant="gauge"
        color="accent"
        :value-text="`已占用 ${mangaCoverCount.toLocaleString()} 张封面 (${mangaImageBytesFormatted})`"
        :label="`书库封面已使用 ${Math.round(budgetPercentage ?? percentage)}%`"
      />
    </section>

    <!-- 分项账单细分清单 -->
    <ul
      class="storage-breakdown list-none flex flex-col gap-2 border-y border-line py-2.5 my-3.5"
      role="list"
    >
      <li class="breakdown-item flex items-start justify-between gap-2">
        <div>
          <span class="block text-xs font-medium text-ink-0 leading-[1.2]">纸间核心资产</span>
          <small class="block text-caption text-ink-2 leading-[1.3]">
            App 外壳 · 脚本 · 字体（离线秒开）
          </small>
        </div>
        <span class="text-xs text-ink-1 whitespace-nowrap font-mono">{{
          coreAssetBytesFormatted
        }}</span>
      </li>

      <li class="breakdown-item flex items-start justify-between gap-2">
        <div>
          <span class="block text-xs font-medium text-ink-0 leading-[1.2]">书库封面缓存</span>
          <small class="block text-caption text-ink-2 leading-[1.3]">
            作品封面与章节封面 · 滚动保留最新
            {{ MANGA_COVER_MAX_BUDGET.toLocaleString() }} 张
          </small>
        </div>
        <span class="text-xs text-ink-1 whitespace-nowrap font-mono">{{
          mangaImageBytesFormatted
        }}</span>
      </li>

      <li v-if="quota > 0" class="breakdown-item flex items-start justify-between gap-2">
        <div>
          <span class="block text-xs font-medium text-ink-0 leading-[1.2]">设备物理总配额</span>
          <small class="block text-caption text-ink-2 leading-[1.3]">
            浏览器物理磁盘分配空间（总容量充裕）
          </small>
        </div>
        <span class="text-xs text-ink-2 whitespace-nowrap font-mono">{{ quotaFormatted }}</span>
      </li>
    </ul>

    <!-- 局域网 HTTP 模式提示 -->
    <div
      v-if="environmentStatus === 'insecure_http'"
      class="storage-notice flex items-center gap-1.5 py-1.5 px-2 mb-2.5 border rounded-1 text-ink-1 text-caption leading-snug font-mono"
    >
      <AppIcon name="info" size="xs" :stroke-width="1.8" />
      <span>当前为局域网 HTTP 模式，离线持久化需在 HTTPS 域名下生效</span>
    </div>

    <!-- 安全边界提示 -->
    <div class="storage-boundary flex items-center gap-1.5 text-ink-2 text-caption leading-[1.35]">
      <AppIcon name="info" size="xs" :stroke-width="1.8" />
      <p class="m-0">仅释放本设备浏览器缓存，绝不影响服务器书库。</p>
    </div>
  </div>
</template>

<style scoped>
/* 双色 --mix 提示底色与边框留在 scoped */
.storage-notice {
  background: --mix(var(--accent), 8%, var(--paper-1));
  border-color: --mix(var(--accent), 25%, var(--line));
}
</style>
