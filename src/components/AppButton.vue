<script setup lang="ts">
import { computed, useAttrs, useSlots } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import AppIcon from '@/components/AppIcon.vue'
import type { IconName } from '@/components/icons'

export interface AppButtonProps {
  /** 视觉变体：primary | secondary | ghost | soft | danger | success | text（无边框纯文字轻按钮） */
  variant?: 'primary' | 'secondary' | 'ghost' | 'soft' | 'danger' | 'success' | 'text'
  /** 尺寸档位 */
  size?: 'xs' | 'sm' | 'md' | 'lg'
  /** 形状外观：default (常规矩形药丸) | circle (正圆图标按钮) | square (圆角方块图标按钮) */
  shape?: 'default' | 'circle' | 'square'
  /** 主题环境：paper (亮色纸间) | reader (阅览室暗室高对比度防御) */
  theme?: 'paper' | 'reader'
  /** 图标名称（单源收敛自 src/components/icons） */
  icon?: IconName
  /** 图标位置：left (默认前缀) | right (后缀) */
  iconPosition?: 'left' | 'right'
  /** 加载中状态 */
  loading?: boolean
  /** 禁用状态 */
  disabled?: boolean
  /** 原生按钮类型（仅在渲染为原生 button 时生效） */
  type?: 'button' | 'submit' | 'reset'
  /** 是否为块级按钮（100% 宽度） */
  block?: boolean
  /** 多态路由目标，若提供则渲染为 RouterLink */
  to?: RouteLocationRaw
  /** 多态外部链接，若提供则渲染为 <a> */
  href?: string
  /** 外链打开方式 */
  target?: string
  /** 外部链接安全属性 */
  rel?: string
  /** 自定义原生 tabindex（禁用或加载态下的多态链接始终强制为 -1） */
  tabindex?: string | number
}

const props = withDefaults(defineProps<AppButtonProps>(), {
  variant: 'secondary',
  size: 'md',
  shape: 'default',
  theme: 'paper',
  iconPosition: 'left',
  loading: false,
  disabled: false,
  type: 'button',
  block: false,
})

const emit = defineEmits<{
  click: [event: MouseEvent]
}>()

const slots = useSlots()
const attrs = useAttrs()

const ICON_ONLY_SIZES: Record<'xs' | 'sm' | 'md' | 'lg', 'xs' | 'sm' | 'md' | 'lg'> = {
  xs: 'xs',
  sm: 'sm',
  md: 'sm',
  lg: 'lg',
}

const BUTTON_WITH_TEXT_ICON_SIZES: Record<'xs' | 'sm' | 'md' | 'lg', 'xs' | 'sm' | 'md' | 'lg'> = {
  xs: 'xs',
  sm: 'xs',
  md: 'xs',
  lg: 'sm',
}

/** 判定是否为纯图标按钮模式（解耦外观形状与内容插槽，支持自定义图标插槽与图文并存） */
const hasCustomSlotContent = computed(() => {
  return Boolean(slots.default || slots.prefix || slots.suffix)
})

const isIconOnly = computed(() => {
  if (!hasCustomSlotContent.value) {
    return props.shape !== 'default' || Boolean(props.icon)
  }
  // 若传入默认插槽但未声明 icon 属性，且指定了正圆/方块形状（如 BackToTop 自定义插槽图标）
  if (props.shape !== 'default' && !props.icon) {
    return true
  }
  return false
})

/** 图标根据按钮尺寸与形态自适应尺寸（常量字典映射驱动） */
const iconSize = computed(() => {
  return isIconOnly.value ? ICON_ONLY_SIZES[props.size] : BUTTON_WITH_TEXT_ICON_SIZES[props.size]
})

/** 多态渲染底层组件感知 */
const isRouterLink = computed(() => Boolean(props.to))
const isAnchor = computed(() => !props.to && Boolean(props.href))
const isLink = computed(() => isRouterLink.value || isAnchor.value)
const isDisabled = computed(() => props.disabled || props.loading)
const isDisabledRouterLink = computed(() => isRouterLink.value && isDisabled.value)

const tag = computed(() => {
  if (isRouterLink.value) return isDisabled.value ? 'span' : 'RouterLink'
  if (isAnchor.value) return 'a'
  return 'button'
})

const computedRel = computed(() => {
  const tokens = (props.rel ?? '').trim().split(/\s+/).filter(Boolean)
  if (props.target?.toLowerCase() === '_blank') {
    const lowerSet = new Set(tokens.map((t) => t.toLowerCase()))
    if (!lowerSet.has('noopener')) tokens.push('noopener')
    if (!lowerSet.has('noreferrer')) tokens.push('noreferrer')
  }
  return tokens.length > 0 ? tokens.join(' ') : undefined
})

const computedTabindex = computed(() => (isLink.value && isDisabled.value ? -1 : props.tabindex))

const rootAttrs = computed(() => {
  if (tag.value === 'button') {
    return {
      type: props.type,
      disabled: isDisabled.value,
    }
  }
  if (isDisabledRouterLink.value) {
    return {
      role: 'link',
      'aria-disabled': 'true',
    }
  }
  if (tag.value === 'RouterLink') {
    return {
      to: props.to,
      target: props.target,
      rel: computedRel.value,
    }
  }
  return {
    href: isDisabled.value ? undefined : props.href,
    target: isDisabled.value ? undefined : props.target,
    rel: isDisabled.value ? undefined : computedRel.value,
    role: isDisabled.value ? 'link' : undefined,
    'aria-disabled': isDisabled.value ? 'true' : undefined,
  }
})

const btnClasses = computed(() => [
  'btn',
  `btn-${props.variant}`,
  `btn-${props.size}`,
  {
    'btn-block': props.block,
    'is-loading': props.loading,
    'is-disabled': isDisabled.value,
    'is-icon-only': isIconOnly.value,
    [`btn-shape-${props.shape}`]: props.shape !== 'default',
    'is-reader': props.theme === 'reader',
    'touch-target': props.shape === 'circle' || props.shape === 'square' || isIconOnly.value,
    'touch-target--y':
      (props.size === 'xs' || props.size === 'sm') &&
      props.shape === 'default' &&
      !isIconOnly.value,
  },
])

function handleClick(event: MouseEvent) {
  if (isDisabled.value) {
    event.preventDefault()
    event.stopPropagation()
    return
  }
  emit('click', event)
}

// 开发环境无障碍安全护栏：纯图标按钮必须提供无障碍描述
if (import.meta.env.DEV) {
  if (isIconOnly.value && !attrs['aria-label'] && !attrs['title'] && !attrs['aria-labelledby']) {
    console.warn(
      `[AppButton] 纯图标按钮必须提供 'aria-label' 或 'title' 属性以保证无障碍访问 (WCAG 4.1.2).`,
      { icon: props.icon, shape: props.shape },
    )
  }
}
</script>

<template>
  <component
    :is="tag"
    v-bind="rootAttrs"
    :class="btnClasses"
    :tabindex="computedTabindex"
    :aria-busy="loading ? 'true' : undefined"
    @click="handleClick"
  >
    <!-- 纯图标模式渲染 -->
    <template v-if="isIconOnly">
      <span v-if="loading" class="btn-spinner" aria-hidden="true"></span>
      <AppIcon v-else-if="icon && !$slots.default" :name="icon" :size="iconSize" />
      <slot v-else></slot>
    </template>

    <!-- 标准图文模式渲染 -->
    <template v-else>
      <span v-if="loading" class="btn-spinner" aria-hidden="true"></span>
      <span v-else-if="$slots.prefix || (icon && iconPosition !== 'right')" class="btn-prefix">
        <slot v-if="$slots.prefix" name="prefix"></slot>
        <AppIcon v-else-if="icon" :name="icon" :size="iconSize" />
      </span>

      <span class="btn-content">
        <slot></slot>
      </span>

      <span
        v-if="($slots.suffix || (icon && iconPosition === 'right')) && !loading"
        class="btn-suffix"
      >
        <slot v-if="$slots.suffix" name="suffix"></slot>
        <AppIcon v-else-if="icon" :name="icon" :size="iconSize" />
      </span>
    </template>
  </component>
</template>

<style scoped>
.btn-content {
  display: inline-flex;
  align-items: center;
  gap: inherit;
}

.btn-prefix,
.btn-suffix {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.btn-spinner {
  width: 1em;
  height: 1em;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: spin 0.75s linear infinite;
  flex-shrink: 0;
}

@media (prefers-reduced-motion: reduce) {
  .btn-spinner {
    animation-duration: 4s;
  }
}

/* 形状外观：正圆与圆角方块 */
.btn-shape-circle,
.btn-shape-square,
.is-icon-only {
  padding: 0;
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
}

.btn-shape-circle {
  border-radius: 50%;
}

.btn-shape-square {
  border-radius: var(--radius-2);
}

/* 尺寸与宽高映射（支持外部通过 --btn-size 精细覆写紧凑图标触发器尺寸） */
.btn-shape-circle,
.btn-shape-square,
.is-icon-only {
  width: var(--btn-size, var(--_btn-size, var(--control-md)));
  height: var(--btn-size, var(--_btn-size, var(--control-md)));
  min-height: var(--btn-size, var(--_btn-size, var(--control-md)));
}

.btn-shape-circle.btn-xs,
.btn-shape-square.btn-xs,
.is-icon-only.btn-xs {
  --_btn-size: 1.75rem;
}

.btn-shape-circle.btn-sm,
.btn-shape-square.btn-sm,
.is-icon-only.btn-sm {
  --_btn-size: var(--control-sm);
}

.btn-shape-circle.btn-md,
.btn-shape-square.btn-md,
.is-icon-only.btn-md {
  --_btn-size: if(media(width <= 680px): var(--control-sm); else: var(--control-md));
}

.btn-shape-circle.btn-lg,
.btn-shape-square.btn-lg,
.is-icon-only.btn-lg {
  --_btn-size: var(--control-lg);
}

/* 图标按钮 ghost 变体质感（实墨暖纸轻透底，避免长列表全量高频 blur） */
.btn-shape-circle.btn-ghost,
.btn-shape-square.btn-ghost {
  --_btn-bg: --mix(var(--paper-0), 92%);
  --_btn-fg: var(--ink-1);
  --_btn-border: var(--line);
  box-shadow: var(--shadow-1);
}

@media (hover: hover) {
  .btn-shape-circle.btn-ghost:hover:not(.is-disabled):not(:disabled),
  .btn-shape-square.btn-ghost:hover:not(.is-disabled):not(:disabled) {
    transform: if(media(prefers-reduced-motion: reduce): none; else: scale(1.06));
    --_btn-bg: var(--paper-0);
    --_btn-border: var(--line-strong);
    --_btn-fg: var(--ink-0);
  }
}

/* 链接多态下的禁用态表现（排除加载态，避免宿主 opacity < 1 与旋转子层触发 iOS WebKit 组合成层裁切 1px 顶边） */
.btn.is-disabled:not(.is-loading),
.btn.is-disabled:not(.is-loading):hover {
  cursor: not-allowed;
  opacity: 0.55;
  transform: none;
  box-shadow: none;
  pointer-events: auto;
}

/* 加载态保持宿主 opacity: 1，统一通过 --mix() 柔化局部外观令牌，覆盖全部变体与暗室主题，根治 iOS Safari 1px 圆角顶边中段裁切 */
.btn.is-loading,
.btn.is-loading:hover {
  cursor: not-allowed;
  opacity: 1;
  transform: none;
  box-shadow: none;
  pointer-events: auto;
  background-color: --mix(var(--_btn-bg), 60%);
  color: --mix(var(--_btn-fg), var(--_btn-loading-fg, 65%));
  border-color: --mix(var(--_btn-border), 55%);
}

/* 阅读器暗室主题高对比度防御（WCAG AA 级标准） */
.btn.is-reader.btn-ghost {
  --_btn-bg: var(--reader-surface-strong);
  --_btn-border: var(--reader-line-strong);
  --_btn-fg: var(--reader-ink);
}

@media (hover: hover) {
  .btn.is-reader.btn-ghost:hover:not(.is-disabled):not(:disabled) {
    --_btn-bg: var(--reader-surface-hover);
  }
}

.btn.is-reader.btn-primary {
  --_btn-bg: var(--stamp-accent-bg);
  --_btn-border: var(--stamp-accent-bg);
  --_btn-fg: var(--accent-contrast);
}

@media (hover: hover) {
  .btn.is-reader.btn-primary:hover:not(.is-disabled):not(:disabled) {
    --_btn-bg: --mix(var(--stamp-accent-bg), 84%, black);
    --_btn-border: --mix(var(--stamp-accent-bg), 84%, black);
  }
}

.btn.is-reader.btn-secondary {
  --_btn-bg: var(--reader-surface-strong);
  --_btn-fg: var(--reader-ink);
  --_btn-border: var(--reader-line-strong);
  --_btn-loading-fg: 65%;
}

.btn.is-reader.btn-shape-circle.btn-ghost,
.btn.is-reader.btn-shape-square.btn-ghost {
  --_btn-bg: var(--reader-scrim-soft);
  --_btn-border: var(--reader-line-strong);
  --_btn-fg: var(--reader-ink);
}

.btn.is-reader.btn-text {
  --_btn-bg: transparent;
  --_btn-fg: var(--reader-ink);
}

@media (hover: hover) {
  .btn.is-reader.btn-text:hover:not(.is-disabled):not(:disabled) {
    --_btn-bg: var(--reader-surface-strong);
  }
}

.btn.is-reader.btn-text:active:not(.is-disabled):not(:disabled) {
  --_btn-bg: var(--reader-surface-hover);
}

.btn.is-reader.btn-text:focus-visible {
  outline-color: var(--reader-accent);
}
</style>
