<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { useClipboard } from '@vueuse/core'
import AppPopover from '@/components/AppPopover.vue'
import AppButton from '@/components/AppButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import { useAuth } from '@/composables/useAuth'
import { useToast } from '@/composables/useToast'
import { formatDirectLink } from '@/utils/url'

const { username, logout, getStoredToken, isDirectPass } = useAuth()
const { toast } = useToast()
const { copy, copied } = useClipboard({ copiedDuring: 1500, legacy: true })

const isOpen = ref(false)
const isConfirming = ref(false)
const loggingOut = ref(false)

const cancelBtnRef = useTemplateRef<InstanceType<typeof AppButton>>('cancelBtnRef')
const promptBtnRef = useTemplateRef<InstanceType<typeof AppButton>>('promptBtnRef')

const trimmedName = computed(() => username.value.trim())
const displayName = computed(() => trimmedName.value || '阅览室读者')
const badgeLabel = computed(() =>
  trimmedName.value ? `〔 读者 · ${trimmedName.value} 〕` : '〔 阅览室读者 〕',
)

function onOpen() {
  cancelReturn()
}

async function handleCopyRoamLink() {
  const token = getStoredToken()
  if (!token) {
    toast('未找到当前借阅口令', 'error')
    return
  }
  const roamUrl = formatDirectLink(window.location.href, token)
  try {
    await copy(roamUrl)
    toast('已复制跨端入馆链接，在新设备打开输入您的 PIN 码即可入座', 'success')
  } catch {
    toast('复制失败，请手动长按或选中复制', 'error')
  }
}

async function handlePromptReturn() {
  isConfirming.value = true
  await nextTick()
  cancelBtnRef.value?.$el?.focus?.()
}

async function cancelReturn() {
  isConfirming.value = false
  await nextTick()
  promptBtnRef.value?.$el?.focus?.()
}

async function handleConfirmReturn() {
  if (loggingOut.value) return
  loggingOut.value = true
  const wasDirectPass = isDirectPass.value
  try {
    await logout()
    isOpen.value = false
    isConfirming.value = false
    toast(wasDirectPass ? '已退出单本阅读' : '已交还借阅凭证，设备席位已释放', 'info')
  } catch {
    toast('注销失败，请稍后重试', 'error')
  } finally {
    loggingOut.value = false
  }
}
</script>

<template>
  <AppPopover
    v-model:open="isOpen"
    side="bottom"
    align="end"
    arrow
    width="20.5rem"
    role="dialog"
    aria-label="读者借阅凭证卡"
    @open="onOpen"
  >
    <template #default="{ open, targetId }">
      <button
        type="button"
        class="header-badge-btn touch-target reader-badge-btn"
        :title="`持证读者：${displayName}（点击查看借阅凭证）`"
        :aria-label="`持证读者：${displayName}，点击展开借阅凭证`"
        :aria-expanded="open"
        :aria-controls="targetId"
        :commandfor="targetId"
        command="toggle-popover"
        aria-haspopup="dialog"
      >
        <AppIcon name="book-open" size="xs" :stroke-width="1.8" />
        <span class="header-badge-btn__label reader-label truncate tracking-[0.02em] max-w-35">{{
          badgeLabel
        }}</span>
      </button>
    </template>

    <template #content>
      <div class="flex flex-col gap-3 p-3 text-ink-0 bg-paper-0">
        <!-- 头部印章与标题 -->
        <header
          class="flex items-start justify-between gap-2 pb-2 border-b border-dashed border-line"
        >
          <div class="flex flex-col gap-0.5">
            <div class="flex items-center gap-1.5">
              <AppIcon name="book-open" size="sm" class="text-accent" />
              <h3
                class="card-title m-0 font-display text-sm font-semibold text-ink-0 tracking-[0.04em]"
              >
                借阅凭证
              </h3>
            </div>
            <span class="card-subtitle text-caption tracking-[0.12em] text-ink-2 font-mono">
              READER PASS
            </span>
          </div>

          <span
            class="status-seal font-mono text-caption py-px px-1.5 rounded-1 bg-paper-1 text-ink-1 border border-line whitespace-nowrap"
          >
            {{ isDirectPass ? '〔 单本沙箱 〕' : '〔 持证阅览 〕' }}
          </span>
        </header>

        <!-- 读者信息卡 -->
        <div class="flex flex-col gap-2">
          <div class="flex flex-col gap-0.5 py-2 px-2.5 bg-paper-1 border border-line rounded-1">
            <span class="text-caption text-ink-2 font-mono">{{
              isDirectPass ? '沙箱阅览' : '持证读者'
            }}</span>
            <strong
              class="plate-name text-sm font-display text-ink-0 tracking-[0.02em] wrap-anywhere"
            >
              {{ displayName }}
            </strong>
          </div>

          <div
            class="privilege-note flex items-start gap-1.5 py-1.5 px-2 text-caption text-ink-2 leading-snug bg-paper-1 border border-dashed border-line rounded-1"
          >
            <AppIcon
              :name="isDirectPass ? 'book-open' : 'heart'"
              size="xs"
              class="shrink-0 mt-0.5 text-accent"
            />
            <span class="flex-1">
              {{
                isDirectPass
                  ? '单本专属阅览 · 阅读进度独立保存在本作'
                  : '专属书架已就绪 · 个人收藏与阅读进度已独立绑定'
              }}
            </span>
          </div>

          <AppButton
            v-if="!isDirectPass"
            variant="ghost"
            size="sm"
            block
            class="btn-copy-roam inline-flex items-center justify-center gap-1.5 w-full py-2 px-3 font-body text-caption text-ink-1 bg-paper-1 border border-line-strong rounded-1 cursor-pointer transition-colors hover:bg-paper-2 hover:text-ink-0 hover:border-accent"
            :class="{ copied }"
            title="复制专属直达链接，发给自己在新设备打开输入 PIN 码入座"
            @click="handleCopyRoamLink"
          >
            <template #prefix>
              <AppIcon :name="copied ? 'check' : 'external-link'" size="xs" />
            </template>
            <span>{{ copied ? '已复制跨端链接' : '复制入馆链接（换设备看）' }}</span>
          </AppButton>
        </div>

        <!-- 底部交还操作 -->
        <footer class="pt-2 border-t border-dashed border-line">
          <div
            v-if="isConfirming"
            class="confirm-box flex flex-col gap-2.5 p-2.5 bg-paper-1 border border-dashed border-line rounded-1"
            role="group"
            :aria-label="isDirectPass ? '确认退出单本阅读' : '确认交还借阅凭证'"
          >
            <div class="flex flex-col gap-0.5">
              <span class="confirm-title text-sm font-display font-semibold text-ink-0">{{
                isDirectPass ? '确定退出当前阅读？' : '确定交还借阅凭证？'
              }}</span>
              <p class="m-0 text-caption text-ink-2 leading-snug">
                {{
                  isDirectPass
                    ? '退出后将清空本次临时会话，回到门禁页面。'
                    : '交还后将释放本设备席位，后续仍可凭原口令随时入座。'
                }}
              </p>
            </div>
            <div class="confirm-actions grid grid-cols-2 gap-2">
              <AppButton
                ref="cancelBtnRef"
                variant="secondary"
                size="sm"
                class="justify-center min-h-control-sm"
                :disabled="loggingOut"
                @click="cancelReturn"
              >
                {{ isDirectPass ? '继续阅读' : '暂不交还' }}
              </AppButton>
              <AppButton
                variant="danger"
                size="sm"
                class="justify-center min-h-control-sm"
                :loading="loggingOut"
                @click="handleConfirmReturn"
              >
                {{ isDirectPass ? '确认退出' : '确认释放席位' }}
              </AppButton>
            </div>
          </div>

          <AppButton
            v-else
            ref="promptBtnRef"
            variant="secondary"
            size="sm"
            icon="logout"
            class="btn-return-pass w-full justify-center"
            @click="handlePromptReturn"
          >
            <span>{{ isDirectPass ? '退出单本阅读' : '交还借阅凭证' }}</span>
          </AppButton>
        </footer>
      </div>
    </template>
  </AppPopover>
</template>

<style scoped>
/* 顶栏徽章 --mix 底色与焦点偏移、已复制成功态 --mix 留在 scoped */
.reader-badge-btn {
  --_focus-offset: 2px;
  background-color: --mix(var(--paper-0), 60%, var(--paper-1));
}

.btn-copy-roam.copied {
  color: var(--success);
  border-color: --mix(var(--success), 45%);
  background: --mix(var(--success), 8%, var(--paper-1));
}
</style>
