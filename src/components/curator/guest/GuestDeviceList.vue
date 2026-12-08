<script setup lang="ts">
/**
 * @file GuestDeviceList.vue
 * @description 访客授权设备抽屉列表组件。
 *
 * 核心功能：
 * - 呈现已绑定物理设备名称、最近活跃时间及 IP；
 * - 提供单设备下线踢出按钮，配合 VueUse `refAutoReset` 实现 4 秒自动重置的防误触二次确认。
 */

import { refAutoReset } from '@vueuse/core'
import AppButton from '@/components/AppButton.vue'
import { formatRelativeTime, GUEST_ACTION_CONFIRMATION_WINDOW_MS } from './guestUtils'
import type { GuestDevice } from '@/types'

const props = defineProps<{
  /** 绑定的物理设备列表 */
  devices?: GuestDevice[]
  /** 所属通行证 ID */
  passId: number
  /** 当前正在异步操作中的通行证 ID（用于全局 loading 互斥锁定） */
  operatingId: number | null
}>()

const emit = defineEmits<{
  /** 触发移除指定设备请求 */
  removeDevice: [passId: number, deviceId: number]
}>()

/** 局部防误触二次确认：记录待踢出的设备 ID，4 秒未确认自动重置为 null */
const confirmKickDeviceId = refAutoReset<number | null>(null, GUEST_ACTION_CONFIRMATION_WINDOW_MS)

/** 唤起下线确认状态 */
function requestKick(deviceId: number) {
  confirmKickDeviceId.value = deviceId
}

/** 取消下线 */
function cancelKick() {
  confirmKickDeviceId.value = null
}

/** 确认踢出设备并派发事件 */
function confirmKick(deviceId: number) {
  emit('removeDevice', props.passId, deviceId)
  confirmKickDeviceId.value = null
}
</script>

<template>
  <ul v-if="devices && devices.length > 0" class="list-none m-0 p-0 flex flex-col gap-1.5">
    <li
      v-for="dev in devices"
      :key="dev.id"
      class="flex-between gap-2 bg-paper-0 border border-line rounded-1 py-1 px-2"
    >
      <div class="flex items-center flex-wrap gap-2 min-w-0">
        <span class="font-semibold text-xs text-ink-0">{{ dev.device_name }}</span>
        <span class="text-caption text-ink-2">
          活跃于 {{ formatRelativeTime(dev.last_active_at) }}
        </span>
        <span
          v-if="dev.last_ip"
          class="font-mono text-caption text-ink-2 py-px px-1 bg-paper-2 rounded-1"
        >
          {{ dev.last_ip }}
        </span>
      </div>

      <!-- 单设备踢除二次确认防误触 -->
      <div class="inline-flex items-center gap-1">
        <template v-if="confirmKickDeviceId === dev.id">
          <span class="text-caption font-semibold text-accent">下线？</span>
          <AppButton
            variant="danger"
            size="xs"
            class="device-kick-action confirm-yes text-caption py-0.5 px-1.5 min-h-6 font-semibold"
            :disabled="operatingId !== null"
            @click="confirmKick(dev.id)"
          >
            踢出
          </AppButton>
          <AppButton
            variant="ghost"
            size="xs"
            class="device-kick-action confirm-no text-caption py-0.5 px-1.5 min-h-6"
            @click="cancelKick"
          >
            取消
          </AppButton>
        </template>
        <AppButton
          v-else
          shape="circle"
          variant="text"
          size="xs"
          icon="close"
          class="device-kick-btn"
          :title="`将设备「${dev.device_name}」踢下线`"
          :aria-label="`将设备「${dev.device_name}」踢下线`"
          :disabled="operatingId !== null"
          @click="requestKick(dev.id)"
        />
      </div>
    </li>
  </ul>
</template>

<style scoped>
.device-kick-btn {
  color: var(--ink-2);
}

@media (hover: hover) {
  .device-kick-btn:hover:not(:disabled):not(:active) {
    color: var(--accent);
    background-color: var(--accent-soft);
  }
}

.device-kick-btn:active:not(:disabled) {
  color: var(--accent-strong);
  background-color: --mix(var(--accent), 24%);
}
</style>
