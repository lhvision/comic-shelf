<script setup lang="ts">
/**
 * @file ChapterGroupsModal.vue
 * @description 单本漫画章节分组管理对话框（Chapter Groups Management Modal）。
 *
 * 核心机制：
 * 1. 默认展示并锁定主连载正文分组（default），避免单行本等衍生分组产生重复画页；
 * 2. 呈现作品提供的全部可用分组（available_groups），支持勾选收录或取消收录；
 * 3. 勾选新分组将增量拉取对应章节信息并追加至全书末尾；
 * 4. 取消已有分组需二次确认知悉，确认后安全裁剪章节并物理清理磁盘已缓存画页以释放空间。
 */

import { computed, ref, watch } from 'vue'
import Modal from '@/components/Modal.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import { api } from '@/api/client'
import { useToast } from '@/composables/useToast'
import type { ComicGroupSummary } from '@/types'

const MAIN_CHAPTER_GROUP_KEY = 'default'

const open = defineModel<boolean>('open', { default: false })

const props = defineProps<{
  source: string
  sourceId: string
  availableGroups: ComicGroupSummary[]
  selectedGroups: string[]
}>()

const emit = defineEmits<{
  cancel: []
  updated: []
}>()

const { toast } = useToast()

const selected = ref<string[]>([])
const initialSelected = ref<string[]>([])
const saving = ref(false)
const ackRemove = ref(false)

watch(
  open,
  (isOpen) => {
    if (isOpen) {
      const active = props.selectedGroups?.length ? props.selectedGroups : [MAIN_CHAPTER_GROUP_KEY]
      selected.value = [...active]
      initialSelected.value = [...active]
      ackRemove.value = false
    }
  },
  { immediate: true },
)

function cancelModal() {
  if (saving.value) return
  open.value = false
  emit('cancel')
}

/** 被用户取消勾选的已有分组 */
const removedGroups = computed(() => {
  return initialSelected.value.filter((k) => !selected.value.includes(k))
})

/** 是否存在需要裁剪并清理本地磁盘的分组 */
const hasRemoved = computed(() => removedGroups.value.length > 0)

/** 首个可操作的分组键（用于弹窗打开时的初始焦点，跳过默认锁定分组） */
const firstSelectableGroupKey = computed(
  () =>
    props.availableGroups.find(
      (g) =>
        g.key !== MAIN_CHAPTER_GROUP_KEY &&
        !(selected.value.length === 1 && selected.value.includes(g.key)),
    )?.key ?? null,
)

/** 是否有变更 */
const hasChanges = computed(() => {
  if (selected.value.length !== initialSelected.value.length) return true
  return selected.value.some((k) => !initialSelected.value.includes(k))
})

/** 获取分组显示名称 */
function getGroupName(key: string): string {
  const g = props.availableGroups.find((item) => item.key === key)
  return g?.name || key
}

function toggleGroup(key: string) {
  if (key === MAIN_CHAPTER_GROUP_KEY) {
    // 默认主连载组不可取消
    return
  }
  if (selected.value.includes(key)) {
    if (selected.value.length === 1) {
      toast('至少需要保留一个章节分组', 'info')
      return
    }
    selected.value = selected.value.filter((k) => k !== key)
  } else {
    selected.value.push(key)
  }
}

async function handleSave() {
  if (saving.value) return
  if (hasRemoved.value && !ackRemove.value) {
    toast('请先确认已知晓移除章节画页操作', 'info')
    return
  }

  saving.value = true
  try {
    // 确保 default 分组始终在所选列表中（若可用分组包含 default）
    const finalSelected = [...selected.value]
    if (
      props.availableGroups.some((g) => g.key === MAIN_CHAPTER_GROUP_KEY) &&
      !finalSelected.includes(MAIN_CHAPTER_GROUP_KEY)
    ) {
      finalSelected.unshift(MAIN_CHAPTER_GROUP_KEY)
    }

    await api.updateComicGroups(props.source, props.sourceId, finalSelected)
    toast('章节分组已更新')
    emit('updated')
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Modal
    v-model:open="open"
    title="章节分组管理"
    size="md"
    :prevent-close="saving"
    @cancel="cancelModal"
  >
    <div class="flex flex-col gap-4">
      <div
        class="flex items-start gap-2 p-3 rounded-2 bg-paper-1 border border-line text-xs text-ink-2 leading-normal"
      >
        <AppIcon name="info" class="text-ink-2 shrink-0 mt-0.5" />
        <div>
          默认仅收录正文连载，避免收录 100% 重复的单行本。如需收录衍生分组，可在此勾选追加。
        </div>
      </div>

      <div class="flex flex-col gap-2" role="list">
        <div
          v-for="g in availableGroups"
          :key="g.key"
          class="group-item flex items-center gap-3 py-3 px-4 rounded-2 border border-line transition-colors select-none"
          :class="{ 'is-default': g.key === MAIN_CHAPTER_GROUP_KEY }"
          @click="toggleGroup(g.key)"
        >
          <label class="flex items-center cursor-pointer" @click.stop>
            <input
              type="checkbox"
              class="w-4.5 h-4.5 accent-accent cursor-pointer disabled:cursor-not-allowed disabled:opacity-70"
              :checked="selected.includes(g.key)"
              :autofocus="g.key === firstSelectableGroupKey"
              :disabled="
                g.key === MAIN_CHAPTER_GROUP_KEY ||
                (selected.length === 1 && selected.includes(g.key))
              "
              @change="toggleGroup(g.key)"
            />
          </label>

          <div class="flex flex-col gap-1 flex-1">
            <div class="flex items-center gap-2">
              <span class="text-sm font-semibold text-ink-0">{{ g.name }}</span>
              <span
                v-if="g.key === MAIN_CHAPTER_GROUP_KEY"
                class="inline-flex items-center gap-1 py-0.5 px-1.5 rounded-1 bg-paper-1 text-ink-2 text-caption"
              >
                <AppIcon name="lock" size="xs" />
                正文连载（主分组）
              </span>
            </div>
            <div class="text-xs text-ink-2">共 {{ g.count }} 话 / 卷</div>
          </div>
        </div>
      </div>

      <!-- 移除分组时的危险确认提示区 -->
      <Transition name="fade-slide">
        <div
          v-if="hasRemoved"
          class="danger-warning-box flex flex-col gap-2 p-3 rounded-2 bg-danger-soft mt-1"
        >
          <div class="flex items-center gap-2 text-danger font-semibold text-sm">
            <AppIcon name="trash" />
            <span>即将移除章节与清理磁盘</span>
          </div>
          <div class="text-xs text-ink-1 leading-normal">
            取消勾选「{{
              removedGroups.map(getGroupName).join('、')
            }}」后，相关章节将从全书中剔除，且该分组已下载的本地画页与缩略图将被<strong>物理永久删除</strong>以释放空间。
          </div>
          <label class="flex items-center gap-2 cursor-pointer mt-1">
            <input
              v-model="ackRemove"
              type="checkbox"
              class="w-4 h-4 accent-danger cursor-pointer"
            />
            <span class="text-xs font-medium text-danger">
              我已知晓并确认移除这些章节画页（不可撤销）
            </span>
          </label>
        </div>
      </Transition>
    </div>

    <template #footer>
      <div class="flex justify-end gap-2">
        <AppButton variant="secondary" :disabled="saving" @click="cancelModal"> 取消 </AppButton>
        <AppButton
          variant="primary"
          :loading="saving"
          :disabled="saving || !hasChanges || (hasRemoved && !ackRemove)"
          @click="handleSave"
        >
          {{ saving ? '保存中…' : '保存更改' }}
        </AppButton>
      </div>
    </template>
  </Modal>
</template>

<style scoped>
/* 分组项默认态与 --mix 悬停态留在 scoped，确保 .is-default 与 :hover 优先级一致 */
.group-item {
  background-color: var(--paper-0);
  cursor: pointer;
}

.group-item:hover {
  border-color: var(--line-strong);
  background-color: --mix(var(--paper-1), 60%, var(--paper-0));
}

.group-item.is-default {
  cursor: default;
  background-color: var(--paper-1);
}

/* fade-slide 过渡时长变量与 --mix 危险描边留在 scoped */
.danger-warning-box {
  --_fade-duration: 0.2s;
  border: 1px solid --mix(var(--danger), 30%);
}
</style>
