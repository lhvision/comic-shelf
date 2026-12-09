<script setup lang="ts">
/**
 * @file GatePasswordInput.vue
 * @description 门禁专属密码/口令输入组件。
 *
 * 封装能力：
 * 1. 左侧锁头/通行证图标与右侧明文/密文眼眸切换；
 * 2. 基于 VueUse useFocus 提供声明式无重排自动聚焦；
 * 3. 错误态警示边框与状态感知；
 * 4. 密码输入字体与占位符对齐。
 */

import { ref, useTemplateRef } from 'vue'
import { useFocus } from '@vueuse/core'
import AppIcon from '@/components/AppIcon.vue'
import type { IconName } from '@/components/icons'

const modelValue = defineModel<string>({ default: '' })

const props = withDefaults(
  defineProps<{
    id?: string
    placeholder?: string
    autocomplete?: string
    inputmode?: 'text' | 'numeric' | 'decimal' | 'tel' | 'search' | 'email' | 'url'
    pattern?: string
    maxlength?: number
    disabled?: boolean
    error?: boolean
    autofocus?: boolean
    icon?: IconName
    monospace?: boolean
  }>(),
  {
    id: undefined,
    placeholder: '',
    autocomplete: 'current-password',
    inputmode: undefined,
    pattern: undefined,
    maxlength: undefined,
    disabled: false,
    error: false,
    autofocus: false,
    icon: 'lock',
    monospace: false,
  },
)

const showPassword = ref(false)
const inputRef = useTemplateRef<HTMLInputElement>('inputRef')

if (props.autofocus) {
  useFocus(inputRef, { initialValue: true })
}

defineExpose({
  focus: () => inputRef.value?.focus(),
  inputEl: inputRef,
})
</script>

<template>
  <div class="field input-wrap" :class="{ error }">
    <span class="input-icon" aria-hidden="true">
      <AppIcon :name="icon" size="md" />
    </span>
    <input
      :id="id"
      ref="inputRef"
      v-model="modelValue"
      :type="showPassword ? 'text' : 'password'"
      class="gate-input"
      :class="(monospace || inputmode === 'numeric') && 'is-monospace font-mono tracking-[0.15em]'"
      :placeholder="placeholder"
      :autocomplete="autocomplete"
      :inputmode="inputmode"
      :pattern="pattern"
      :maxlength="maxlength"
      :disabled="disabled"
    />
    <button
      type="button"
      class="btn-toggle-eye touch-target relative grid place-items-center py-2 px-3 bg-transparent border-0 text-ink-2 cursor-pointer rounded-1 transition-colors hover:text-ink-0"
      :aria-label="showPassword ? '隐藏口令' : '显示口令'"
      :disabled="disabled"
      @click="showPassword = !showPassword"
    >
      <AppIcon :name="showPassword ? 'eye-off' : 'eye'" size="18" />
    </button>
  </div>
</template>

<style scoped>
/* 错误态与 :has(:user-invalid) 原生校验伪类留在 scoped */
.input-wrap.error,
.input-wrap:has(.gate-input:user-invalid) {
  border-color: var(--accent-strong);
}

.gate-input:user-invalid {
  color: var(--accent-strong);
}
</style>
