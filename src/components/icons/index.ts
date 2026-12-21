/**
 * @file src/components/icons/index.ts
 * @description 纸间 · Paper Room 矢量图标单源注册表（零 Vue 依赖）。
 *
 * 设计契约（ADR 0046）：
 * - 全站图标统一由 UnoCSS `presetIcons` + `@iconify-json/ph`（Phosphor）在构建期按需生成纯 CSS 遮罩；
 * - 本文件同时被 `uno.config.ts`（`safelist`）与 `src/components/AppIcon.vue` 消费，保证图标名、类型与生成样式三处单源一致；
 * - 实体/器物类图标采用 `duotone`（100% 浓墨轮廓 + 20% 淡墨衬底，随 `currentColor` 自动适配暖纸/朱砂/暗室）；
 * - 实心喜欢态采用 `fill`；纯开放几何/方向符号（`close`/`check`/`plus`/`minus`/`menu`/`refresh`/箭头/折角）
 *   及在 12–14px 淡墨或空实对比场景下易被底衬干扰的 `info` / `logout` / `heart` 采用同套 `regular`；
 * - 全部类名使用短横线写法（`i-ph-*`），与 `uno.config.ts` 的 `separators: [':']` 契约一致。
 */

/** 纸间语义图标名 → UnoCSS Phosphor 图标类名映射表（单源真相） */
export const ICON_REGISTRY = {
  close: 'i-ph-x',
  check: 'i-ph-check',
  heart: 'i-ph-heart',
  'heart-filled': 'i-ph-heart-fill',
  search: 'i-ph-magnifying-glass-duotone',
  info: 'i-ph-info',
  more: 'i-ph-dots-three-outline-duotone',
  'arrow-left': 'i-ph-arrow-left',
  'arrow-right': 'i-ph-arrow-right',
  'arrow-up': 'i-ph-arrow-up',
  'arrow-down': 'i-ph-arrow-down',
  'chevron-down': 'i-ph-caret-down',
  'chevron-up': 'i-ph-caret-up',
  menu: 'i-ph-list',
  upload: 'i-ph-upload-duotone',
  download: 'i-ph-download-duotone',
  camera: 'i-ph-camera-duotone',
  'external-link': 'i-ph-arrow-square-out-duotone',
  refresh: 'i-ph-arrows-clockwise',
  plus: 'i-ph-plus',
  minus: 'i-ph-minus',
  lock: 'i-ph-lock-duotone',
  unlock: 'i-ph-lock-open-duotone',
  'book-open': 'i-ph-book-open-duotone',
  eye: 'i-ph-eye-duotone',
  'eye-off': 'i-ph-eye-slash-duotone',
  archive: 'i-ph-archive-duotone',
  globe: 'i-ph-globe-duotone',
  trash: 'i-ph-trash-duotone',
  users: 'i-ph-users-duotone',
  copy: 'i-ph-copy-duotone',
  logout: 'i-ph-sign-out',
  pause: 'i-ph-pause-duotone',
  play: 'i-ph-play-duotone',
  repeat: 'i-ph-repeat',
  'skip-back': 'i-ph-skip-back-duotone',
  'skip-forward': 'i-ph-skip-forward-duotone',
  'message-square': 'i-ph-chat-text-duotone',
  film: 'i-ph-film-strip-duotone',
  tag: 'i-ph-tag-duotone',
  'picture-in-picture': 'i-ph-picture-in-picture-duotone',
  upscale: 'i-ph-scan-duotone',
} as const

/** 全站已登记语义图标名联合类型 */
export type IconName = keyof typeof ICON_REGISTRY

/** 预设图标尺寸档位 → 像素值映射表 */
export const ICON_SIZE_MAP = {
  xs: '12px',
  sm: '14px',
  md: '16px',
  lg: '20px',
  xl: '24px',
  '2xl': '28px',
  '3xl': '36px',
} as const

/** 图标预设尺寸档位 */
export type IconPresetSize = keyof typeof ICON_SIZE_MAP

/** 图标尺寸属性类型（支持预设档位、数字像素或任意合法 CSS 长度） */
export type IconSize = IconPresetSize | number | (string & {})

/** 供 `uno.config.ts` `safelist` 消费的已登记图标类名列表 */
export const ICON_SAFELIST: readonly string[] = Object.values(ICON_REGISTRY)

/**
 * 解析语义图标名对应的 UnoCSS 图标类名（带原型键防穿透校验）。
 *
 * @param name 语义图标名
 * @returns 已登记的 `i-ph-*` 类名；未登记时返回 `undefined`
 */
export function resolveIconClass(name: string): string | undefined {
  if (typeof name !== 'string') return undefined
  return Object.hasOwn(ICON_REGISTRY, name) ? ICON_REGISTRY[name as IconName] : undefined
}

/**
 * 将 `<AppIcon>` 的 `size` 属性规范化为合法 CSS 长度值。
 *
 * @param size 预设档位、数字像素或 CSS 长度字符串
 * @returns CSS 长度值（如 `'16px'`、`'1.25rem'`）
 */
export function resolveIconSize(size: IconSize): string {
  if (typeof size === 'number') return `${size}px`
  if (Object.hasOwn(ICON_SIZE_MAP, size)) return ICON_SIZE_MAP[size as IconPresetSize]
  return /^\d+(?:\.\d+)?$/.test(size) ? `${size}px` : size
}
