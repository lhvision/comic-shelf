<script setup lang="ts">
/**
 * @file DirectPassModal.vue
 * @description 单本沙箱临时直达阅读通行证签发弹窗（Single-Book Sandbox Direct Pass Modal）。
 *
 * 核心设计哲学（Paper Room Design Metaphor）：
 * 1. 【古籍借阅笺隐喻】：将原本生硬冰冷的“网络时效配置”升华为私人阅览室的“图书借阅笺 / 藏书票”，沉淀纸墨温润感；
 * 2. 【四档认知黄金法则】：收敛为 ≤4 档黄金时效（2小时速览、24小时推荐、3天数日、7天长效），消除决策阻力；
 * 3. 【无障碍单选组 (ARIA RadioGroup)】：原生支持键盘方向键（←/→/↑/↓）循环切换与 Enter 回车直接签发，全状态高对比朱砂反馈；
 * 4. 【100% 严守设计 Token 契约】：彻底清除虚构 Token，全量收敛至 tokens.css（--paper-*, --ink-*, --accent* 等）；
 * 5. 【即时校验与焦点流转】：起始页码越界实时防护，生成后自动平滑聚焦复制按钮，提供一键复制与扫码开卷双轨支撑。
 */

import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useClipboard } from '@vueuse/core'
import Modal from '@/components/Modal.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import { api } from '@/api/client'
import { MAX_DIRECT_PASS_TTL_SECONDS } from '@/api/modules/auth'
import { useToast } from '@/composables/useToast'
import { MAX_TEMPORAL_EPOCH_MS } from '@/utils/format'
import type { DirectPassResponse } from '@/types'

const open = defineModel<boolean>('open', { default: false })

const props = withDefaults(
  defineProps<{
    /** 漫画图源 Provider (jm, local, picacg) */
    source: string
    /** 漫画车号 / 唯一 ID */
    sourceId: string
    /** 漫画标题 */
    title: string
    /** 全书总页数 */
    pageCount: number
    /** 上次阅读页码 */
    lastRead?: number
    /** 是否已开启对访客全局隐藏（全局隐藏优先于单本直达链接） */
    hiddenFromGuest?: boolean
  }>(),
  {
    lastRead: undefined,
    hiddenFromGuest: false,
  },
)

const { toast } = useToast()
const { copy, copied } = useClipboard({ copiedDuring: 2000, legacy: true })

/** 有效借阅时长选项配置（严格遵循 ≤4 黄金认知负荷） */
interface DurationOption {
  seconds: number
  label: string
  desc: string
  recommended?: boolean
}

const RECOMMENDED_DIRECT_PASS_TTL_SECONDS = 24 * 60 * 60

const DURATION_OPTIONS: DurationOption[] = [
  { seconds: 2 * 60 * 60, label: '2 小时', desc: '临时速览' },
  {
    seconds: RECOMMENDED_DIRECT_PASS_TTL_SECONDS,
    label: '24 小时',
    desc: '1 天 · 推荐',
    recommended: true,
  },
  { seconds: 3 * 24 * 60 * 60, label: '3 天', desc: '数日畅读' },
  { seconds: MAX_DIRECT_PASS_TTL_SECONDS, label: '7 天', desc: '长效借阅' },
]

const startPage = ref(props.lastRead && props.lastRead > 1 ? props.lastRead : 1)
const selectedTtl = ref(RECOMMENDED_DIRECT_PASS_TTL_SECONDS)
const generating = ref(false)
const generatedPass = ref<DirectPassResponse | null>(null)

const copyButtonEl = useTemplateRef<InstanceType<typeof AppButton>>('copyButtonEl')
const durationGroupEl = useTemplateRef<HTMLDivElement>('durationGroupEl')

// 弹窗每次打开时重置状态为健康默认值
watch(
  open,
  (isOpen) => {
    if (isOpen) {
      startPage.value = props.lastRead && props.lastRead > 1 ? props.lastRead : 1
      selectedTtl.value = RECOMMENDED_DIRECT_PASS_TTL_SECONDS
      generatedPass.value = null
    }
  },
  { immediate: true },
)

/** 起始页码合法性实时校验 */
const isPageValid = computed(() => {
  const page = startPage.value
  return (
    typeof page === 'number' &&
    Number.isInteger(page) &&
    page >= 1 &&
    page <= Math.max(1, props.pageCount)
  )
})

/** 计算完整的绝对直达 URL */
const fullDirectUrl = computed(() => {
  if (!generatedPass.value) return ''
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : ''
  return `${origin}${generatedPass.value.direct_url}`
})

/** 格式化到期时间（基线原生 Temporal.Instant） */
const formattedExpiry = computed(() => {
  if (!generatedPass.value) return ''
  const epochMs = Math.trunc(generatedPass.value.expires_at * 1000)
  if (!Number.isFinite(epochMs) || epochMs <= 0 || epochMs > MAX_TEMPORAL_EPOCH_MS) return ''
  try {
    return Temporal.Instant.fromEpochMilliseconds(epochMs).toLocaleString(undefined, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return ''
  }
})

/** 快速将起始页码设为第 1 页 */
function setFirstPage() {
  startPage.value = 1
}

/** 快速将起始页码设为上次阅读进度 */
function setLastReadPage() {
  if (props.lastRead && props.lastRead > 0) {
    startPage.value = Math.min(props.lastRead, Math.max(1, props.pageCount))
  }
}

/** 键盘单选切换处理（左右上下方向键导航） */
function handleDurationKeydown(event: KeyboardEvent, currentIndex: number) {
  let targetIndex = -1
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    event.preventDefault()
    targetIndex = (currentIndex + 1) % DURATION_OPTIONS.length
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    event.preventDefault()
    targetIndex = (currentIndex - 1 + DURATION_OPTIONS.length) % DURATION_OPTIONS.length
  }

  if (targetIndex >= 0) {
    const nextOpt = DURATION_OPTIONS[targetIndex]
    if (nextOpt) {
      selectedTtl.value = nextOpt.seconds
      nextTick(() => {
        const buttons = durationGroupEl.value?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
        buttons?.[targetIndex]?.focus()
      })
    }
  }
}

/** 触发接口生成直达通行证 */
async function handleGenerate() {
  if (props.hiddenFromGuest) {
    toast('全局隐藏作品禁止签发单本直达链接，请先取消对访客隐藏', 'error')
    return
  }
  if (!isPageValid.value || generating.value) return
  generating.value = true
  try {
    const validPage = Math.min(
      Math.max(1, Math.floor(startPage.value || 1)),
      Math.max(1, props.pageCount),
    )
    const res = await api.createDirectPass({
      source: props.source,
      source_id: props.sourceId,
      page_index: validPage,
      ttl_seconds: selectedTtl.value,
    })
    generatedPass.value = res
    toast('已成功签发单本沙箱直达链接', 'success')
    // 聚焦复制按钮以便键盘用户快速复制
    await nextTick()
    if (copyButtonEl.value?.$el instanceof HTMLElement) {
      copyButtonEl.value.$el.focus()
    }
  } catch (e) {
    toast(e instanceof Error ? e.message : '签发单本直达链接失败，请重试', 'error')
  } finally {
    generating.value = false
  }
}

/** 复制生成的直达链接 */
async function handleCopy() {
  if (!fullDirectUrl.value) return
  try {
    await copy(fullDirectUrl.value)
    toast('已复制直达阅读链接到剪贴板', 'success')
  } catch {
    toast('复制失败，请手动长按或选中复制', 'error')
  }
}

/** 重新配置与生成 */
function handleRegenerate() {
  generatedPass.value = null
}

function handleClose() {
  open.value = false
}
</script>

<template>
  <Modal
    v-model:open="open"
    title="签发单本借阅通行证"
    variant="paper"
    size="md"
    :prevent-close="generating"
  >
    <div class="flex flex-col gap-4">
      <!-- 头部作品题眉与页码提示 -->
      <div class="flex-between gap-2 pb-2.5 border-b border-line">
        <div class="flex items-baseline gap-2 overflow-hidden">
          <span class="font-display font-semibold text-ink-0 text-md truncate" :title="title">
            《{{ title }}》
          </span>
          <span class="whitespace-nowrap shrink-0 text-xs text-ink-2">
            全书共 {{ pageCount }} 页
          </span>
        </div>
        <div
          class="inline-flex items-center gap-1 py-0.5 px-2 rounded-pill bg-paper-1 border border-line text-ink-1 text-caption font-medium shrink-0"
          title="单本物理沙箱已开启，受访者无法离开当前漫画"
        >
          <AppIcon name="lock" size="xs" />
          <span>单本隔离</span>
        </div>
      </div>

      <!-- 全局隐藏冲突阻断告示 -->
      <div
        v-if="hiddenFromGuest"
        class="flex gap-2.5 p-3 rounded-2 bg-danger-soft border border-danger"
        role="alert"
      >
        <AppIcon name="eye-off" size="sm" class="text-danger shrink-0 mt-0.5" />
        <div class="text-xs leading-body text-ink-0">
          <strong class="block text-danger mb-0.5">全局隐藏作品禁止签发单本直达链接</strong>
          <p class="m-0 text-ink-1">
            该作品已设为「对访客隐藏」，全局隐藏优先于单本直达链接。如需分享，请先在「编辑资料」中关闭对访客隐藏。
          </p>
        </div>
      </div>

      <!-- 主视图过渡区（配置表单 ⇄ 借阅票笺） -->
      <Transition name="fade-slide" mode="out-in">
        <!-- 未生成：配置表单 -->
        <div v-if="!generatedPass" key="config" class="config-form flex flex-col gap-4">
          <!-- 起始页码设置 -->
          <div class="field-group">
            <label class="text-sm font-semibold text-ink-1" for="direct-pass-page">
              起始阅读页码
            </label>
            <div class="flex items-center gap-2 flex-wrap">
              <div
                class="inline-flex items-center gap-1.5 bg-paper-0 border border-line rounded-1 py-1 px-2 transition-colors focus-within:border-accent"
              >
                <input
                  id="direct-pass-page"
                  v-model.number="startPage"
                  type="number"
                  min="1"
                  :max="pageCount"
                  :disabled="hiddenFromGuest"
                  :autofocus="!hiddenFromGuest"
                  class="w-16 p-0 border-0 bg-transparent text-sm font-mono font-semibold text-center outline-none"
                  :class="isPageValid ? 'text-ink-0' : 'text-danger'"
                  @keydown.enter="handleGenerate"
                />
                <span class="select-none text-xs text-ink-2">/ {{ pageCount }} 页</span>
              </div>
              <div class="quick-page-buttons flex gap-1.5 ml-auto">
                <AppButton
                  size="sm"
                  variant="ghost"
                  type="button"
                  :disabled="startPage === 1"
                  @click="setFirstPage"
                >
                  第 1 页
                </AppButton>
                <AppButton
                  v-if="lastRead && lastRead > 1"
                  size="sm"
                  variant="ghost"
                  type="button"
                  :disabled="startPage === lastRead"
                  @click="setLastReadPage"
                >
                  上次进度 (第 {{ lastRead }} 页)
                </AppButton>
              </div>
            </div>
            <p v-if="!isPageValid" class="text-xs text-danger font-medium">
              请输入 1 到 {{ pageCount }} 之间的有效画页序号
            </p>
            <p v-else class="text-xs text-ink-2">受访者点开直达链接后将直接从该页开卷阅读。</p>
          </div>

          <!-- 有效借阅时长设置（ARIA RadioGroup 键盘可导航） -->
          <div class="field-group">
            <label class="text-sm font-semibold text-ink-1" id="ttl-group-label">
              有效借阅时长 (到期自动作废)
            </label>
            <div
              ref="durationGroupEl"
              class="duration-grid grid gap-2"
              role="radiogroup"
              aria-labelledby="ttl-group-label"
            >
              <button
                v-for="(opt, idx) in DURATION_OPTIONS"
                :key="opt.seconds"
                type="button"
                role="radio"
                class="duration-card relative flex flex-col items-center justify-center min-h-17 py-2 px-1 rounded-2 border border-line bg-paper-0 cursor-pointer outline-none"
                :class="{ 'is-active': selectedTtl === opt.seconds }"
                :aria-checked="selectedTtl === opt.seconds"
                :tabindex="selectedTtl === opt.seconds ? 0 : -1"
                @click="selectedTtl = opt.seconds"
                @keydown="handleDurationKeydown($event, idx)"
              >
                <span
                  v-if="opt.recommended"
                  class="absolute -top-1.5 -right-1 py-px px-1 text-caption font-semibold leading-none text-accent-contrast bg-accent rounded-pill shadow-1"
                >
                  推荐
                </span>
                <span class="duration-label text-sm font-semibold text-ink-0 transition-colors">
                  {{ opt.label }}
                </span>
                <span class="duration-desc text-caption text-ink-2 mt-0.5 transition-colors">
                  {{ opt.desc }}
                </span>
                <span
                  v-if="selectedTtl === opt.seconds"
                  class="absolute bottom-1 right-1 text-accent flex"
                  aria-hidden="true"
                >
                  <AppIcon name="check" size="xs" />
                </span>
              </button>
            </div>
          </div>

          <!-- 物理沙箱安全边界告示 -->
          <div class="flex gap-2.5 p-3 rounded-2 bg-paper-1 border border-line">
            <AppIcon name="lock" size="sm" class="text-accent shrink-0 mt-0.5" />
            <div class="text-xs leading-body text-ink-1">
              <strong class="block text-ink-0 mb-0.5">单本专属沙箱保护</strong>
              <p class="m-0">
                受访者仅能阅读当前这本画集，地址栏参数将在开卷后自动脱敏，且绝无法漫游书架或修改任何馆藏数据。
              </p>
            </div>
          </div>
        </div>

        <!-- 已生成：典雅借阅票笺与一键复制 -->
        <div v-else key="result" class="result-panel flex flex-col gap-3">
          <div
            class="direct-pass-voucher flex flex-col gap-3 p-fluid-5 rounded-3 bg-paper-0 border border-dashed border-line-strong shadow-1"
          >
            <div class="flex-between flex-wrap gap-2 border-b border-line pb-2">
              <div
                class="inline-flex items-center gap-1.5 font-semibold text-sm text-accent-strong"
              >
                <AppIcon name="check" size="sm" />
                <span>纸间 · 借阅笺已立</span>
              </div>
              <span class="font-mono text-caption tracking-[0.05em] text-ink-1">单本沙箱</span>
            </div>

            <div class="flex flex-col gap-1.5">
              <div class="flex text-xs items-baseline">
                <span class="w-22 text-ink-2 shrink-0">典藏作品</span>
                <span class="text-ink-0 font-medium truncate" :title="title">《{{ title }}》</span>
              </div>
              <div class="flex text-xs items-baseline">
                <span class="w-22 text-ink-2 shrink-0">启阅画页</span>
                <span class="text-ink-0 font-medium truncate">
                  第 {{ generatedPass.page_index }} 页 / 共 {{ pageCount }} 页
                </span>
              </div>
              <div class="flex text-xs items-baseline">
                <span class="w-22 text-ink-2 shrink-0">借阅时效</span>
                <span class="text-ink-0 font-medium truncate">
                  约 {{ Math.round((generatedPass.expires_in / 3600) * 10) / 10 }} 小时（至
                  {{ formattedExpiry }}）
                </span>
              </div>
            </div>

            <div class="flex gap-2 mt-1 max-xs:flex-col">
              <input
                type="text"
                readonly
                aria-label="生成的单本阅读直达链接"
                :value="fullDirectUrl"
                class="link-input flex-1 min-w-0 w-full py-2 px-3 rounded-1 border border-line bg-paper-1 text-ink-0 text-xs font-mono outline-none focus:border-accent"
                @focus="($event.target as HTMLInputElement).select()"
              />
              <AppButton
                ref="copyButtonEl"
                variant="primary"
                size="md"
                class="btn-copy shrink-0 max-xs:w-full"
                :icon="copied ? 'check' : 'copy'"
                type="button"
                @click="handleCopy"
              >
                {{ copied ? '已复制链接' : '复制直达链接' }}
              </AppButton>
            </div>
          </div>

          <div class="flex gap-2.5 p-3 rounded-2 bg-paper-1 border border-line">
            <AppIcon name="info" size="sm" class="text-accent shrink-0 mt-0.5" />
            <div class="text-xs leading-body text-ink-1">
              <strong class="block text-ink-0 mb-0.5">即点即读 · 零门槛借阅</strong>
              <p class="m-0">
                好友点开链接无需注册或输入口令，阅读过程中地址栏凭据自动隐匿，到期自动失效。
              </p>
            </div>
          </div>
        </div>
      </Transition>
    </div>

    <template #footer>
      <div class="modal-footer-actions flex justify-end gap-2 w-full">
        <AppButton v-if="generatedPass" variant="ghost" type="button" @click="handleRegenerate">
          重新配置
        </AppButton>
        <AppButton variant="secondary" type="button" :disabled="generating" @click="handleClose">
          {{ generatedPass ? '完成' : '取消' }}
        </AppButton>
        <AppButton
          v-if="!generatedPass"
          variant="primary"
          type="button"
          :loading="generating"
          :disabled="hiddenFromGuest || !isPageValid"
          @click="handleGenerate"
        >
          立即签发
        </AppButton>
      </div>
    </template>
  </Modal>
</template>

<style scoped>
/* fade-slide 偏移变量与容器查询上下文留在 scoped */
.config-form,
.result-panel {
  --_slide-y: 4px;
}

/* 古籍借阅笺四角内凹弧（Chromium 148+ & Safari/iOS 27.3+ 双引擎原生） */
.direct-pass-voucher {
  corner-shape: scoop;
}

.config-form {
  container-type: inline-size;
}

/* 4 档黄金时效卡片栅格（按弹窗容器宽度自适应折行） */
.duration-grid {
  grid-template-columns: repeat(4, 1fr);
}

@container (width <= 440px) {
  .duration-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}

/* 单选卡片多状态交互与后代激活态留在 scoped */
.duration-card {
  transition:
    border-color var(--duration-1) var(--ease-out),
    background-color var(--duration-1) var(--ease-out),
    transform var(--duration-1) var(--ease-out);
}

.duration-card:hover {
  border-color: var(--line-strong);
  background-color: var(--paper-1);
}

.duration-card:active {
  transform: scale(0.97);
}

.duration-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.duration-card.is-active {
  border-color: var(--accent);
  background-color: var(--accent-soft);
}

.duration-card.is-active .duration-label {
  color: var(--accent-strong);
}

.duration-card.is-active .duration-desc {
  color: var(--accent-strong);
  opacity: 0.88;
}
</style>
