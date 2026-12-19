<script setup lang="ts">
import Modal from '@/components/Modal.vue'
import AppButton from '@/components/AppButton.vue'
import AppDropdown, { type DropdownOption } from '@/components/AppDropdown.vue'
import AppProgressBar from '@/components/AppProgressBar.vue'
import { computed, ref } from 'vue'

/**
 * 详情页操作栏 —— 阅读/存档/编辑 + 「更多」收纳菜单（分享/追加/刷新/分组/重订/危险移出）+ 紧凑进度条。
 * 纯展示组件：需要父级配合的值由 props 传入，动作以 emit 上抛。
 *
 * 主次层级：
 * - 主操作仅「继续阅读」使用 primary；「从第 1 页开始」「存档全部」「编辑资料」作为高频次级按钮外露；
 * - 「分享单本…」「增量追加…」「刷新资料」「章节分组管理…」「重新装订…」「移出书库…」按分组收拢进「更多 ⋯」下拉菜单；
 * - 「移出书库」弹窗强制二次确认并勾选「我已了解」方可激活。
 * 从头阅读保护：
 * - 读者在「在读（1 < lastRead < pageCount）」状态下点击「从第 1 页开始」，弹轻量 Modal 进行二次确认；
 * - 未读（lastRead <= 1）或已读完（lastRead >= pageCount）则直接开读。
 */
const props = withDefaults(
  defineProps<{
    /** 作品标题（用于危险确认文案） */
    title: string
    lastRead: number
    /** 「继续阅读」按钮文案；多章节时父级会带章节定位，缺省保持旧「第 N 页」文案。 */
    lastReadLabel?: string
    cachePercent: number
    caching: boolean
    refreshing?: boolean
    cacheComplete: boolean
    cachedPages: number
    pageCount: number
    canWrite?: boolean
    /** 详情是否仍在占位加载中（保持按钮原地挂载，仅短时禁用写操作防误触与后插跳动） */
    loading?: boolean
    source?: string
    customPages?: boolean
    /** 是否包含多个章节分组（如连载与单行本） */
    hasMultipleGroups?: boolean
    /** 是否对访客全局隐藏（开启后禁止签发单本直达链接） */
    hiddenFromGuest?: boolean
  }>(),
  {
    canWrite: true,
    loading: false,
    source: 'jm',
    customPages: false,
    refreshing: false,
    hasMultipleGroups: false,
    hiddenFromGuest: false,
  },
)

const emit = defineEmits<{
  startReading: [page?: number]
  cacheAll: []
  refreshMetadata: []
  removeComic: []
  editMetadata: []
  appendPages: []
  replacePages: []
  shareDirect: []
  manageGroups: []
}>()

/** 移除确认弹窗开合 */
const removeOpen = ref(false)
/** 二次确认勾选 */
const ackRemove = ref(false)

const moreOptions = computed<DropdownOption[]>(() => {
  const list: DropdownOption[] = []
  if (props.canWrite) {
    list.push(
      {
        key: 'share_direct',
        label: '分享单本…',
        disabled: props.hiddenFromGuest,
        hint: props.hiddenFromGuest ? '已全局隐藏' : '直达链接',
      },
      {
        key: 'append_pages',
        label: '增量追加…',
        hint: '加页/加话',
      },
    )
    if (props.source !== 'local' && !props.customPages) {
      list.push({
        key: 'refresh_metadata',
        label: props.refreshing ? '刷新中…' : '刷新资料',
        disabled: props.refreshing || props.caching,
        hint: '同步远端',
      })
    }
    if (props.hasMultipleGroups) {
      list.push({
        key: 'manage_groups',
        label: '章节分组管理…',
        hint: '连载/单行本',
      })
    }
    list.push({
      key: 'replace_pages',
      label: '重新装订…',
      hint: '重订画页',
    })
  }
  if (list.length > 0) {
    list.push({
      key: 'sep_danger',
      label: '',
      separator: true,
    })
  }
  list.push({
    key: 'remove',
    label: '移出书库…',
    danger: true,
    hint: '不可撤销',
  })
  return list
})

const moreActionHandlers = new Map<string | number, () => void>([
  ['remove', () => requestRemove()],
  ['share_direct', () => emit('shareDirect')],
  ['append_pages', () => emit('appendPages')],
  ['refresh_metadata', () => emit('refreshMetadata')],
  ['replace_pages', () => emit('replacePages')],
  ['manage_groups', () => emit('manageGroups')],
])

function onMoreSelect(option: DropdownOption) {
  if (props.loading || option.disabled) return
  moreActionHandlers.get(option.key)?.()
}

const removeBody = computed(
  () =>
    `《${props.title}》的已存档画页与封面会被永久删除（共 ${props.cachedPages}/${props.pageCount} 页）。` +
    ' 移出后如需再次阅读须重新收录并存档，此操作不可撤销。',
)

function requestRemove() {
  ackRemove.value = false
  removeOpen.value = true
}

function cancelRemove() {
  removeOpen.value = false
}

function confirmRemove() {
  removeOpen.value = false
  ackRemove.value = false
  emit('removeComic')
}

/** 从头阅读确认弹窗开合 */
const restartOpen = ref(false)

const restartChapterLocation = computed(() => {
  if (!props.lastReadLabel) return ''
  const clean = props.lastReadLabel.replace(/^继续阅读\s*·\s*/, '').trim()
  if (clean === `第 ${props.lastRead} 页`) return ''
  return clean
})

function handleStartFromFirst() {
  if (props.lastRead > 1 && props.lastRead < props.pageCount) {
    restartOpen.value = true
  } else {
    emit('startReading', 1)
  }
}

function confirmRestart() {
  restartOpen.value = false
  emit('startReading', 1)
}

function prefetchReader() {
  void import('@/views/ReaderView.vue').catch(() => {})
}
</script>

<template>
  <div class="detail-actions mt-fluid-5">
    <div class="surface flex flex-wrap items-center gap-3 py-3 px-4 max-sm:gap-2 max-sm:p-3">
      <AppButton
        variant="primary"
        class="btn-read min-w-36 max-sm:min-w-0 tracking-[0.04em] shadow-1 max-sm:flex-[1_1_100%]"
        type="button"
        :title="
          lastReadLabel && lastRead
            ? `${lastReadLabel} (全书第 ${lastRead} 页)`
            : lastRead
              ? `继续阅读 · 第 ${lastRead} 页`
              : '开始阅读'
        "
        @pointerenter.once="prefetchReader"
        @focusin.once="prefetchReader"
        @touchstart.passive.once="prefetchReader"
        @click="emit('startReading')"
      >
        {{ lastReadLabel || (lastRead ? `继续阅读 · 第 ${lastRead} 页` : '开始阅读') }}
      </AppButton>

      <AppButton
        variant="ghost"
        type="button"
        title="从第 1 页开始阅读"
        @pointerenter.once="prefetchReader"
        @focusin.once="prefetchReader"
        @touchstart.passive.once="prefetchReader"
        @click="handleStartFromFirst"
      >
        从第 1 页开始
      </AppButton>

      <AppButton
        v-if="canWrite && source !== 'local'"
        variant="ghost"
        class="btn-cache"
        type="button"
        :loading="caching"
        :disabled="loading || caching || cacheComplete || customPages || refreshing"
        :title="
          loading
            ? '详情载入中…'
            : customPages
              ? '画页已由馆长重新装订保护，禁止远端自动覆盖'
              : cacheComplete
                ? '所有画页均已存档完成'
                : caching
                  ? `正在后台存档中（${cachePercent}%）`
                  : `存档整本作品至书库（已存档 ${cachedPages}/${pageCount}）`
        "
        @click="emit('cacheAll')"
      >
        {{
          customPages
            ? '已保护（重新装订）'
            : cacheComplete
              ? '已全部存档'
              : caching
                ? `存档中 ${cachePercent}%`
                : '存档全部'
        }}
      </AppButton>

      <AppButton
        v-if="canWrite"
        variant="ghost"
        type="button"
        :disabled="loading"
        :title="loading ? '详情载入中…' : '编辑作品标题、作者、标签与元数据'"
        @click="emit('editMetadata')"
      >
        编辑资料
      </AppButton>

      <AppDropdown
        v-if="canWrite"
        class="ml-auto"
        :options="moreOptions"
        align="end"
        @select="onMoreSelect"
      >
        <template #trigger="{ open, triggerAttrs }">
          <AppButton
            v-bind="triggerAttrs"
            variant="ghost"
            class="more-trigger"
            :class="{ 'is-open': open }"
            type="button"
            icon="more"
            :disabled="loading"
            :title="loading ? '详情载入中…' : '更多操作选项'"
          >
            <span>更多</span>
          </AppButton>
        </template>
      </AppDropdown>
    </div>

    <Modal :open="removeOpen" :title="`将《${title}》移出书库？`" @cancel="cancelRemove">
      <p class="text-ink-1 leading-relaxed">{{ removeBody }}</p>

      <label
        class="remove-ack flex items-start gap-2 mt-4 p-3 border border-line rounded-2 text-sm leading-[1.55]"
      >
        <input v-model="ackRemove" type="checkbox" class="mt-1 accent-accent" />
        <span>我已了解：该作品的已存档画页与记录会被永久删除，且无法撤销。</span>
      </label>

      <template #footer>
        <AppButton variant="ghost" size="md" type="button" autofocus @click="cancelRemove">
          取消
        </AppButton>
        <AppButton
          variant="danger"
          size="md"
          type="button"
          :disabled="!ackRemove"
          @click="confirmRemove"
        >
          确认移出 {{ ackRemove ? '' : '（需勾选确认）' }}
        </AppButton>
      </template>
    </Modal>

    <Modal :open="restartOpen" size="sm" title="从第 1 页重新开始？" @cancel="restartOpen = false">
      <p class="restart-copy text-ink-1 leading-relaxed">
        《{{ title }}》当前已读至<template v-if="restartChapterLocation"
          ><strong>{{ restartChapterLocation }}</strong>（全书第 <strong>{{ lastRead }}</strong> 页
          / 共 <strong>{{ pageCount }}</strong> 页）</template
        ><template v-else
          >第 <strong>{{ lastRead }}</strong> 页（共 <strong>{{ pageCount }}</strong> 页）</template
        >。从头开始阅读将更新你的阅读断点，确定要从卷首重新开始吗？
      </p>

      <template #footer>
        <AppButton variant="ghost" size="md" type="button" autofocus @click="restartOpen = false">
          取消
        </AppButton>
        <AppButton variant="primary" size="md" type="button" @click="confirmRestart">
          确认从头阅读
        </AppButton>
      </template>
    </Modal>

    <div class="flex items-center gap-3 mt-3 max-sm:flex-col max-sm:items-stretch max-sm:gap-1">
      <AppProgressBar
        class="flex-1 min-w-0 max-sm:flex-none"
        :value="cachedPages"
        :max="pageCount"
        variant="track"
        :color="cacheComplete ? 'success' : 'accent'"
        :animated="caching && !cacheComplete"
        :label="`已存档 ${cachedPages} / ${pageCount} 页（${cachePercent}%）`"
        :value-text="`已存档 ${cachedPages} / ${pageCount} 页（${cachePercent}%）`"
      />
      <p
        class="shrink-0 text-xs tabular-nums text-ink-2 whitespace-nowrap max-sm:whitespace-normal max-sm:text-right"
      >
        已存档 {{ cachedPages }} / {{ pageCount }} 页 · {{ cachePercent }}%
      </p>
    </div>
  </div>
</template>

<style scoped>
.detail-actions :deep(.btn) {
  max-width: 100%;
  white-space: normal;
  text-align: center;
}

.restart-copy strong {
  font-weight: 600;
  color: var(--accent-strong);
  font-variant-numeric: tabular-nums;
}

.remove-ack {
  background: --mix(var(--paper-1), 55%);
}
</style>
