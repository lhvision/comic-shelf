<script setup lang="ts">
/**
 * @file GuestSuccessVoucher.vue
 * @description 通行证印发成功后就地呈现的水墨凭据卡组件。
 *
 * 核心功能：
 * - 呈现访客名称、有效期、设备席位与完整/脱敏口令；
 * - 复制专属免密直达链接 / 通行口令（带 1.5s VueUse `refAutoReset` 成功反馈）；
 * - 提供「继续印发」与「查看名册」快捷动作按钮。
 */

import AppButton from '@/components/AppButton.vue'
import GuestPassActions from './GuestPassActions.vue'
import { formatTimestamp } from './guestUtils'
import type { GuestPass } from '@/types'

defineProps<{
  /** 新生成的通行证实体 */
  pass: GuestPass
}>()

const emit = defineEmits<{
  /** 触发继续印发下一张 */
  issueNext: []
  /** 触发返回现存名册 */
  viewRoster: []
}>()
</script>

<template>
  <div class="issued-voucher-card flex flex-col gap-4 bg-paper-0 rounded-3 p-fluid-5 shadow-2">
    <div
      class="flex flex-col items-center gap-1 text-center pb-3 border-b border-dashed border-line"
    >
      <span class="font-mono text-caption font-semibold text-accent-strong tracking-[0.08em]">
        〔 通行凭据已印发 〕
      </span>
      <h3 class="m-0 font-display text-lg font-bold text-ink-0 max-w-full wrap-anywhere">
        {{ pass.username }}
      </h3>
      <p class="m-0 text-caption text-ink-2">
        专属通行证已印发，有效期至
        {{ formatTimestamp(pass.expires_at) }}，支持 {{ pass.max_devices }} 台席位（首次打开自设 PIN
        码绑定）。
      </p>
    </div>

    <GuestPassActions :pass="pass" variant="voucher" />

    <div class="flex-between gap-3 pt-3 border-t border-line max-xs:flex-col max-xs:items-stretch">
      <AppButton
        variant="secondary"
        size="md"
        icon="plus"
        class="voucher-nav-btn flex-1"
        @click="emit('issueNext')"
      >
        <span>继续登记下一张</span>
      </AppButton>
      <AppButton
        variant="ghost"
        size="md"
        class="voucher-nav-btn flex-1"
        @click="emit('viewRoster')"
      >
        <span>查看现存名册</span>
      </AppButton>
    </div>
  </div>
</template>

<style scoped>
/* 双色 --mix 边框与古籍藏书票四角内凹弧（Chromium 139+ & Safari/iOS 27.3+ 双引擎原生） */
.issued-voucher-card {
  border: 1px solid --mix(var(--accent), 35%, var(--line));
  corner-shape: scoop;
}
</style>
