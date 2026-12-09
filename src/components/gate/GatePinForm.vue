<script setup lang="ts">
/**
 * @file GatePinForm.vue
 * @description 门禁第三阶段：已认领借阅证 PIN 码验证表单。
 */

import { ref } from 'vue'
import { MAX_GUEST_PIN_LENGTH, MIN_GUEST_PIN_LENGTH } from '@/api/modules/auth'
import { useAuth } from '@/composables/useAuth'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import GatePasswordInput from '@/components/gate/GatePasswordInput.vue'

const { submitting, errorMessage, pendingToken, username, login, resetAuthFormState } = useAuth()

const inputPin = ref('')

async function handlePinSubmit() {
  if (submitting.value) return
  const pin = inputPin.value.trim()
  if (!pin) return
  await login(pendingToken.value, pin)
}

function handleBackToSecret() {
  resetAuthFormState()
}
</script>

<template>
  <form class="gate-form" @submit.prevent="handlePinSubmit">
    <div class="claim-info-card active flex-between py-3 px-4 border border-line-strong rounded-2">
      <div
        class="claim-badge active inline-flex items-center gap-1 text-xs font-semibold py-badge-y px-badge-x bg-paper-0 text-accent-strong border rounded-1"
      >
        <AppIcon name="book-open" size="xs" />
        <span>读者借书证</span>
      </div>
      <div class="text-xs text-ink-1">
        读者：<strong class="text-ink-0 font-semibold">{{ username || '已认领访客' }}</strong>
      </div>
    </div>

    <div class="form-item">
      <label for="login-pin" class="form-label">
        请输入您的 {{ MIN_GUEST_PIN_LENGTH }}~{{ MAX_GUEST_PIN_LENGTH }} 位个人 PIN 码
      </label>
      <GatePasswordInput
        id="login-pin"
        v-model="inputPin"
        :placeholder="`输入 ${MIN_GUEST_PIN_LENGTH}~${MAX_GUEST_PIN_LENGTH} 位数字 PIN 码`"
        autocomplete="current-password"
        inputmode="numeric"
        pattern="[0-9]*"
        :maxlength="MAX_GUEST_PIN_LENGTH"
        :disabled="submitting"
        :error="!!errorMessage"
        :autofocus="true"
      />
    </div>

    <p v-if="errorMessage" class="gate-error" role="alert">
      {{ errorMessage }}
    </p>

    <p
      class="flex items-start gap-2 text-xs text-ink-2 m-0 leading-snug py-2 px-3 bg-paper-0 rounded-1 border border-line"
    >
      <AppIcon name="info" size="xs" class="shrink-0 mt-0.5" />
      <span>提示：PIN 码为首次认领时自设；如遗忘可联系馆长在访客簿「清空 PIN」重新设置。</span>
    </p>

    <div class="gate-actions between">
      <AppButton
        type="button"
        variant="ghost"
        size="md"
        icon="arrow-left"
        @click="handleBackToSecret"
      >
        换个口令
      </AppButton>
      <AppButton
        type="submit"
        variant="primary"
        size="md"
        class="gate-submit-btn"
        :loading="submitting"
        :disabled="inputPin.trim().length < MIN_GUEST_PIN_LENGTH"
      >
        验证进入
      </AppButton>
    </div>
  </form>
</template>

<style scoped>
/* --mix 表面与边框留在 scoped */
.claim-info-card.active {
  background: --mix(var(--paper-1), 85%, var(--paper-2));
}

.claim-badge.active {
  border-color: --mix(var(--accent), 30%);
}
</style>
