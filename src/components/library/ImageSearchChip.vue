<script setup lang="ts">
import { ref } from 'vue'
import AppButton from '@/components/AppButton.vue'
import Modal from '@/components/Modal.vue'

const props = defineProps<{
  previewUrl: string
  isSearching: boolean
}>()

const emit = defineEmits<{
  clear: []
}>()

const isModalOpen = ref(false)
</script>

<template>
  <div
    class="search-chip inline-flex items-center gap-1 bg-paper-1 border border-line rounded-2 p-1 h-[2.4rem]"
  >
    <button
      class="relative h-full aspect-square p-0 border-0 bg-transparent rounded-1 overflow-hidden cursor-pointer"
      @click="isModalOpen = true"
      aria-label="查看搜索原图"
    >
      <img :src="previewUrl" alt="搜索原图预览" class="w-full h-full object-cover block" />
      <div v-if="isSearching" class="chip-overlay absolute inset-0 grid place-items-center">
        <span class="chip-spinner size-4 border-2 border-line border-t-accent rounded-full"></span>
      </div>
    </button>
    <AppButton
      shape="circle"
      variant="text"
      size="xs"
      icon="close"
      class="chip-clear-btn"
      aria-label="清除图片"
      @click="emit('clear')"
    />

    <Modal :open="isModalOpen" title="搜索图片" @cancel="isModalOpen = false">
      <div class="flex justify-center items-center bg-paper-1 rounded-2 p-2">
        <img
          :src="previewUrl"
          alt="搜索原图"
          class="max-w-full max-h-[60dvh] object-contain rounded-1"
        />
      </div>
    </Modal>
  </div>
</template>

<style scoped>
.chip-overlay {
  background: --mix(var(--paper-0), 60%);
}

.chip-spinner {
  animation: spin var(--duration-3) linear infinite;
}

.chip-clear-btn {
  --btn-size: 1.5rem;
}
</style>
