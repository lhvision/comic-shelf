<script setup lang="ts">
/**
 * @file GateClaimForm.vue
 * @description 门禁第二阶段：待认领借阅证首次自设 PIN 码与读者称呼认领表单。
 */

import { ref } from 'vue'
import {
  GUEST_PIN_PATTERN,
  MAX_GUEST_NICKNAME_LENGTH,
  MAX_GUEST_PIN_LENGTH,
  MIN_GUEST_PIN_LENGTH,
} from '@/api/modules/auth'
import { useAuth } from '@/composables/useAuth'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import GatePasswordInput from '@/components/gate/GatePasswordInput.vue'

const { submitting, errorMessage, username, claimPass, resetAuthFormState } = useAuth()

const inputNickname = ref('')
const inputPin = ref('')

async function handleClaimSubmit() {
  if (submitting.value) return
  const pin = inputPin.value.trim()
  if (!pin) return
  await claimPass(pin, inputNickname.value.trim() || undefined)
}

function handleBackToSecret() {
  resetAuthFormState()
}
</script>

<template>
  <form class="gate-form" novalidate @submit.prevent="handleClaimSubmit">
    <div class="paper-card flex items-center gap-3 py-3 px-4">
      <div
        class="inline-flex items-center gap-1 font-mono text-caption text-ink-2 py-badge-y px-badge-x bg-paper-1 rounded-1 border border-line shrink-0"
      >
        <AppIcon name="lock" size="xs" />
        <span>待认领凭证</span>
      </div>
      <div class="min-w-0 truncate">
        读者初始称呼：<strong class="text-ink-0 font-semibold">{{ username || '访客读者' }}</strong>
      </div>
    </div>

    <div class="form-item">
      <label for="claim-nickname" class="form-label">自定义称呼（可选）</label>
      <div class="field input-wrap">
        <span class="input-icon" aria-hidden="true">
          <AppIcon name="users" size="md" />
        </span>
        <input
          id="claim-nickname"
          v-model="inputNickname"
          type="text"
          class="gate-input"
          :placeholder="`您的读者昵称 (1~${MAX_GUEST_NICKNAME_LENGTH}字，留空保持原称呼)`"
          :maxlength="MAX_GUEST_NICKNAME_LENGTH"
          :disabled="submitting"
        />
      </div>
    </div>

    <div class="form-item">
      <label for="claim-pin" class="form-label">
        自设数字 PIN 码（{{ MIN_GUEST_PIN_LENGTH }}~{{ MAX_GUEST_PIN_LENGTH }} 位纯数字）
      </label>
      <GatePasswordInput
        id="claim-pin"
        v-model="inputPin"
        placeholder="如 2026"
        autocomplete="new-password"
        inputmode="numeric"
        :pattern="GUEST_PIN_PATTERN"
        :maxlength="MAX_GUEST_PIN_LENGTH"
        :disabled="submitting"
        :error="!!errorMessage"
        :autofocus="true"
      />
    </div>

    <p v-if="errorMessage" class="gate-error" role="alert">
      {{ errorMessage }}
    </p>

    <div class="gate-actions between">
      <AppButton
        type="button"
        variant="ghost"
        size="md"
        icon="arrow-left"
        @click="handleBackToSecret"
      >
        更换口令
      </AppButton>

      <AppButton
        type="submit"
        variant="primary"
        size="md"
        class="gate-submit-btn"
        :loading="submitting"
        :disabled="!inputPin.trim() || inputPin.trim().length < MIN_GUEST_PIN_LENGTH"
      >
        确认认领并进入
      </AppButton>
    </div>
  </form>
</template>
