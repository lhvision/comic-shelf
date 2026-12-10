<script setup lang="ts">
import { ref, watch } from 'vue'
import { api } from '@/api/client'
import { useToast } from '@/composables/useToast'
import { useOfflineSync } from '@/composables/useOfflineSync'
import AppIcon from '@/components/AppIcon.vue'

const props = withDefaults(
  defineProps<{
    source: string
    sourceId: string
    favorite: boolean
    interactive?: boolean
    /** 作品标题，用于独立按钮的无障碍名称上下文（WCAG 2.4.6 / 4.1.2） */
    comicTitle?: string
  }>(),
  { interactive: true },
)

const emit = defineEmits<{
  toggled: [favorite: boolean]
}>()

const localFavorite = ref(props.favorite)
watch(
  () => props.favorite,
  (val) => {
    localFavorite.value = val
  },
)

const busy = ref(false)
const { toast } = useToast()
const { recordOfflineAction } = useOfflineSync()

async function toggle() {
  if (!props.interactive || busy.value) return
  busy.value = true
  const next = !localFavorite.value
  localFavorite.value = next
  emit('toggled', next)
  try {
    await api.setFavorite(props.source, props.sourceId, next)
  } catch (error) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      await recordOfflineAction('favorite', {
        source: props.source,
        sourceId: props.sourceId,
        favorite: next,
      })
      toast('离线已记录，联网后自动同步', 'info')
    } else {
      localFavorite.value = !next
      emit('toggled', !next)
      toast(error instanceof Error ? error.message : '更新喜欢状态失败，请稍后重试', 'error')
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <button
    v-if="interactive"
    class="favorite-button touch-target"
    type="button"
    :aria-pressed="localFavorite"
    :aria-busy="busy || undefined"
    :aria-label="
      comicTitle
        ? localFavorite
          ? `取消喜欢《${comicTitle}》`
          : `标记喜欢《${comicTitle}》`
        : localFavorite
          ? '取消喜欢'
          : '标记喜欢'
    "
    :disabled="busy"
    @click.stop.prevent="toggle"
  >
    <AppIcon :name="localFavorite ? 'heart-filled' : 'heart'" size="md" :stroke-width="1.85" />
  </button>
  <div
    v-else-if="localFavorite"
    class="favorite-badge"
    :aria-label="comicTitle ? `已标记喜欢《${comicTitle}》` : '已标记喜欢'"
    role="img"
  >
    <AppIcon name="heart-filled" size="sm" :stroke-width="1.5" />
  </div>
</template>

<style scoped>
@layer components {
  .favorite-button,
  .favorite-badge {
    position: relative;
    display: grid;
    place-items: center;
    width: var(--_fav-size, 1.875rem);
    height: var(--_fav-size, 1.875rem);
    border-radius: 50%;
  }

  .favorite-button {
    --_focus-radius: 50%;
    --_focus-offset: 1px;
    cursor: pointer;
    border: 1px solid var(--line-strong);
    background: var(--paper-1);
    color: var(--ink-1);
    box-shadow: var(--shadow-1);
    transition:
      scale var(--duration-1) var(--ease-out),
      background-color var(--duration-1) var(--ease-out),
      border-color var(--duration-1) var(--ease-out),
      color var(--duration-1) var(--ease-out);
  }

  @media (hover: hover) {
    .favorite-button:hover:not(:disabled) {
      scale: 1.08;
      border-color: var(--accent);
      background: --mix(var(--paper-0), 92%, var(--accent-soft));
      color: var(--accent);
    }

    .favorite-button[aria-pressed='true']:hover:not(:disabled) {
      background: --mix(var(--stamp-accent-bg), 82%, black);
      border-color: transparent;
      color: var(--accent-contrast);
    }
  }

  .favorite-button[aria-pressed='true'] {
    background: var(--stamp-accent-bg);
    color: var(--accent-contrast);
    border-color: transparent;
  }

  .favorite-button:disabled {
    cursor: wait;
    opacity: 0.7;
  }

  /* 只读态采用无投影印泥淡底描边印章，明确区分于可交互朱砂实印 */
  .favorite-badge {
    border: 1px solid --mix(var(--accent), 35%);
    background: var(--accent-soft);
    color: var(--accent-strong);
    box-shadow: none;
    pointer-events: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .favorite-button {
      transition: none;
    }

    .favorite-button:hover:not(:disabled) {
      scale: none;
    }
  }
}
</style>
