<script setup lang="ts">
/**
 * @file AppIcon.vue
 * @description 纸间 · Paper Room 全站唯一矢量图标渲染入口（ADR 0046）。
 *
 * 底层由 UnoCSS `presetIcons` + `@iconify-json/ph` 在构建期生成纯 CSS 遮罩规则，
 * 经 `src/components/icons/index.ts` 单源注册表映射为 `i-ph-*` 类名，并保留 `.app-icon`
 * 与 `.app-icon--<name>` 语义类名；尺寸通过 `--_icon-size` 注入 `@layer components`，
 * 确保外部 scoped 样式与 UnoCSS 工具类均可按层序无痛覆写。
 */

import { computed } from 'vue'
import { resolveIconClass, resolveIconSize, type IconName, type IconSize } from '@/components/icons'

export type { IconName, IconSize }

const props = withDefaults(
  defineProps<{
    /** 已登记的语义图标名 */
    name: IconName | (string & {})
    /** 图标尺寸（预设档位 `xs`..`3xl`、数字像素或任意合法 CSS 长度） */
    size?: IconSize
  }>(),
  {
    size: 'md',
  },
)

const iconClass = computed(() => resolveIconClass(props.name))
const iconStyle = computed(() => ({ '--_icon-size': resolveIconSize(props.size) }))
</script>

<template>
  <span
    v-if="iconClass"
    class="app-icon"
    :class="[iconClass, `app-icon--${name}`]"
    :style="iconStyle"
    aria-hidden="true"
  />
</template>

<style scoped>
@layer components {
  .app-icon {
    display: inline-block;
    vertical-align: middle;
    flex-shrink: 0;
    width: var(--_icon-size, 1em);
    height: var(--_icon-size, 1em);
  }
}

@media (forced-colors: active) {
  .app-icon.app-icon {
    forced-color-adjust: preserve-parent-color;
    color: inherit;
  }
}
</style>
