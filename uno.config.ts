/**
 * @file uno.config.ts
 * @description 纸间 · Paper Room UnoCSS 混合方案（方案 B / S1-fluid）配置。
 *
 * 设计契约：
 * - 基于 `presetWind4`（Tailwind v4 语义）并锁定 `separators: [':']`，关闭内置 reset 并由 `src/styles/main.css`
 *   `@layer reset` 统一提供 `border: 0 solid;`，使 `border` / `border-t` / `border-dashed` / `border-0`
 *   完全走 `presetWind4` 原生规则且消除旧 Windi `-` 变体分隔符对存量 kebab-case 类名的误拆；
 * - 仅面向 `.vue` 流水线并关闭默认全文件盲扫，改用 `vue-template-class-only` 提取器，排除 `?vue&type=script/style`
 *   及 `?raw/?url` 子请求，只从 `<template>`（含 `?vue&type=template` 片段）静态 `class` 与 `:class` 静态字面量提取词元，
 *   跳过 `<script>`、`<style>`、HTML 注释与非 class 属性（因此原子类须写在 `<template>` 而非 `<script>` `computed` 中）；
 * - 通过 `extendTheme` 整表替换色板、间距、字体、字阶、行高、圆角、阴影、缓动、默认过渡与断点，100% 映射 `src/styles/tokens.css`，
 *   清零默认 Tailwind 魔法色板，从引擎层杜绝 AI Slop；
 * - 通过 `preflights.theme.process` 过滤与 `tokens.css` 同名的自引用变量（如 `--font-mono: var(--font-mono)`），
 *   避免生成循环自定义属性导致全局令牌失效；
 * - 通过 `preprocess` 排除 `main.css` 单源管理的共享类名，杜绝重复生成；
 * - Spacing 采用 S1-fluid 策略：`0..4` 线性 4pt（`0.5..4` 等价 `--space-0-5..4`）；`w-/h-/size-/min-* /max-*` 线性尺寸放行；
 *   大号盒模型间距强制使用流体令牌 `fluid-5..16`（经 `blocklist` 拦截 `p/m/gap/space` ≥5 的正负整数、小数与逻辑/别名形式）；
 * - 通过 `presetIcons` + `@iconify-json/ph`（Phosphor）为 `<AppIcon>` 提供单源纯 CSS 遮罩图标，
 *   经 `safelist` 仅从 `src/components/icons/index.ts` 生成已登记图标并落入 `@layer components`（业务模板禁裸写 `i-*`）；
 * - 通过 `outputToCssLayers` 对接 `main.css` 的 `@layer reset, base, components, utilities;` 四层级联。
 */

import {
  defineConfig,
  presetIcons,
  presetWind4,
  type Extractor,
  type PresetWind4Theme,
} from 'unocss'
import { ICON_SAFELIST } from './src/components/icons/index'

/** 单遍交替匹配 HTML 注释与 `<script>`/`<style>` 块，避免注释中的 `<script>` 误吞 `<template>` 或脚本串内 `<!--` 越界 */
const NON_TEMPLATE_BLOCK_RE = /<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi
const TEMPLATE_BLOCK_RE = /<template\b[^>]*>([\s\S]*)<\/template>/
const STATIC_CLASS_ATTR_RE = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const DYNAMIC_CLASS_ATTR_RE = /(?:^|\s)(?::|v-bind:)class\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const QUOTED_LITERAL_RE = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g
const TEMPLATE_LITERAL_RE = /`([^`\\]*)`/g
const TEMPLATE_INTERP_TOKEN_RE = /\S*\$\{[^}]*\}\S*/g
const UNQUOTED_OBJ_KEY_RE = /(?:[{,]\s*)([A-Za-z_][\w-]*)\s*(?=:)/g
const COMPARISON_PREFIX_RE = /(?:===?|!==?)\s*$/
const VUE_TEMPLATE_QUERY_RE = /[?&]type=template\b/
const VUE_IGNORED_QUERY_RE = /[?&](?:type=(?!template\b)|(?:raw|url)(?:&|$))/

/**
 * 从 Vue SFC `<template>`（或 `?vue&type=template` 原始模板片段）中提取静态 `class` 与 `:class` / `v-bind:class` 静态字面量词元。
 * 通过单遍交替正则剥离 `<script>`、`<style>` 与 HTML 注释，再定位最外层 `<template>...</template>`，
 * 跳过非 class 属性（如 `data-class`、`focus-blur`、SVG `d="..."`）及 `===`/`!==` 比较右值；
 * 支持动态 `:class` 的数组、三元、转义引号字面量、对象引号/无引号键与反引号模板中的静态词元。
 *
 * @param source Vue SFC 完整源码，或 `?vue&type=template` 子请求的原始模板内容
 * @param isTemplateFragment 是否已是剥离外层 `<template>` 标签的模板片段
 * @returns 候选 class 词元列表
 */
export function extractVueTemplateClasses(source: string, isTemplateFragment = false): string[] {
  const stripped = source.replace(NON_TEMPLATE_BLOCK_RE, '')
  const clean = isTemplateFragment ? stripped : (TEMPLATE_BLOCK_RE.exec(stripped)?.[1] ?? '')
  if (!clean) return []

  const tokens: string[] = []
  const push = (raw: string) => {
    for (const m of raw.matchAll(/\S+/g)) tokens.push(m[0])
  }

  for (const m of clean.matchAll(STATIC_CLASS_ATTR_RE)) {
    push(m[1] ?? m[2] ?? '')
  }

  for (const m of clean.matchAll(DYNAMIC_CLASS_ATTR_RE)) {
    const expr = m[1] ?? m[2] ?? ''
    for (const lit of expr.matchAll(QUOTED_LITERAL_RE)) {
      if (!COMPARISON_PREFIX_RE.test(expr.slice(0, lit.index))) push(lit[1] ?? lit[2] ?? '')
    }
    for (const part of expr.matchAll(TEMPLATE_LITERAL_RE)) {
      push((part[1] ?? '').replace(TEMPLATE_INTERP_TOKEN_RE, ' '))
    }
    const noStrings = expr.replace(QUOTED_LITERAL_RE, ' ').replace(TEMPLATE_LITERAL_RE, ' ')
    for (const key of noStrings.matchAll(UNQUOTED_OBJ_KEY_RE)) {
      if (key[1]) tokens.push(key[1])
    }
  }

  return tokens
}

/** 仅扫描 Vue SFC `<template>` class 属性的轻量 UnoCSS 提取器 */
const vueTemplateClassExtractor: Extractor = {
  name: 'vue-template-class-only',
  extract({ code, id }) {
    if (id && (!/\.vue(?:$|\?)/.test(id) || VUE_IGNORED_QUERY_RE.test(id))) return []
    return extractVueTemplateClasses(code, Boolean(id && VUE_TEMPLATE_QUERY_RE.test(id)))
  },
}

/**
 * 保留给 `src/styles/main.css` 单源管理的共享类名集合。
 * 在 `preprocess` 阶段跳过裸词元生成，杜绝与 `main.css` 重复产出。
 */
const RESERVED_NON_UNO_TOKENS = new Set(['container', 'scrollbar-thin'])

/** 纸间字阶动态规则键表（与 `src/styles/tokens.css` `--text-*` 单源对齐） */
export const TEXT_SIZE_TOKENS = ['caption', 'xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl'] as const

/** 纸间过渡时长动态规则键表（与 `src/styles/tokens.css` `--duration-1..3` 单源对齐） */
export const DURATION_TOKENS = ['1', '2', '3'] as const

/** 纸间 Z-Index 动态规则键表（与 `src/styles/tokens.css` `--z-*` 单源对齐） */
export const Z_INDEX_TOKENS = [
  'base',
  'card-stamp',
  'nav',
  'back-to-top',
  'dropdown',
  'header',
  'popover',
  'toast',
  'banner',
  'modal',
  'gate',
] as const

const TEXT_SIZE_RULE_RE = new RegExp(`^text-(${TEXT_SIZE_TOKENS.join('|')})$`)
const DURATION_RULE_RE = new RegExp(`^(?:transition-)?duration-(${DURATION_TOKENS.join('|')})$`)
const Z_INDEX_RULE_RE = new RegExp(`^z-(${Z_INDEX_TOKENS.join('|')})$`)

const BOX_SPACING_PREFIX =
  '(?:p(?:a|-?[xytrblse]|-?(?:block|inline|[bi][se]))?|m(?:a|-?[xytrblse]|-?(?:block|inline|[bi][se]))?|(?:flex-|grid-)?gap(?:-(?:x|y|col|row))?|space-[xy])'
const ROUNDED_PREFIX =
  '(?:(?:border|b)-)?(?:rounded|rd)(?:-(?:[trblse]|[trbl]{2}|[bi][se](?:-[bi][se])?))?'
const BORDER_COLOR_PREFIX = '(?:border|b)(?:-(?:[xytrblse]|block|inline|[bi][se]))?'

const BLOCKED_BOX_SPACING_RE = new RegExp(
  `^-?${BOX_SPACING_PREFIX}-?(?:0*[5-9]|0*[1-9]\\d+)(?:\\.\\d+)?$`,
)
const BLOCKED_ROUNDED_RE = new RegExp(
  `^${ROUNDED_PREFIX}-(?:xs|sm|md|lg|xl|2xl|3xl|4xl|(?:0*[5-9]|0*[1-9]\\d+)(?:\\.\\d+)?)$`,
)
/** 硬编码颜色任意值（`#` / `rgb()` / `hsl()` / `oklch()` / `oklab()` / `lab()` / `lch()` / `hwb()` / `color()`） */
const BLOCKED_ARBITRARY_COLOR_RE = new RegExp(
  `^(?:bg|text|${BORDER_COLOR_PREFIX}|shadow|outline|ring|fill|stroke|from|via|to|decoration|accent|caret)-\\[[^\\]]*(?:#|(?<![a-z-])(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\\()[^\\]]*\\](?:\\/(?:[\\w.-]+|\\[[^\\]]+\\]))?$`,
  'i',
)
/** 纯字面 `px`/`rem` 间距、字号或圆角魔法值（放行 `var()`/`calc()`/`clamp()`/`min()`/`max()` 等公式及 `border`/`outline`/`ring` 宽度） */
const BLOCKED_ARBITRARY_LENGTH_RE = new RegExp(
  `^-?(?:${BOX_SPACING_PREFIX}|text|${ROUNDED_PREFIX})-\\[[^\\]()]*?(?<![a-z0-9.])(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:px|rem)(?![a-z])[^\\]()]*\\](?:\\/(?:[\\w.-]+|\\[[^\\]]+\\]))?$`,
  'i',
)
/** 匹配裸 `i-*` 图标类名（含变体前缀、冒号分隔及 `?mask|?bg|?auto` 模式后缀，与 `@unocss/preset-icons` 规则对齐） */
export const RAW_UNO_ICON_RE = /(?:^|:)i-[\w-]+(?::[\w-]+)?(?:\?(?:mask|bg|auto))?$/i
const ICON_SAFELIST_SET = new Set(ICON_SAFELIST)

/**
 * 纸间响应式与悬停能力自定义媒体查询变体表。
 * - 桌面优先 `max-*` 断点按从宽到窄递增 `parentOrder`（960px → 680px → 480px），精确使用 Level 4 `width <= ...`；
 * - `hover-only` 对应 `@media (hover: hover)`（Wind4 内置 `@hover:` 额外限制 `pointer: fine`）；
 * - 粗指针设备直接使用 Wind4 原生 `pointer-coarse:`，不另造别名。
 */
const MEDIA_VARIANTS: ReadonlyArray<readonly [name: string, query: string, parentOrder: number]> = [
  ['max-md', '(width <= 960px)', 3002],
  ['max-sm', '(width <= 680px)', 3003],
  ['max-xs', '(width <= 480px)', 3004],
  ['hover-only', '(hover: hover)', 3010],
]

export default defineConfig<PresetWind4Theme>({
  content: {
    pipeline: {
      include: [/\.vue(?:$|\?)/],
      exclude: [VUE_IGNORED_QUERY_RE],
    },
  },

  separators: [':'],
  extractorDefault: false,
  extractors: [vueTemplateClassExtractor],

  presets: [
    presetWind4({
      dark: 'media',
      preflights: {
        reset: false,
        theme: {
          process: (entry) => {
            if (typeof entry[1] === 'string' && entry[1].trim() === `var(${entry[0]})`) {
              entry[1] = undefined
            }
          },
        },
      },
    }),
    presetIcons({
      scale: 1,
      mode: 'mask',
      warn: true,
      processor: (cssObject) => {
        // 尺寸统一由 AppIcon.vue `@layer components` 的 `.app-icon { width/height: var(--_icon-size, 1em) }` 托管；
        // 同时移除多余的 `color: inherit`（`<span>` 原生继承 `color`），避免同在 `@layer components` 且加载晚于
        // `main.css` 的 `.i-ph-*` 静默覆写 `main.css` 共享图标类（如 `.fold-badge-icon` / `.sentinel-icon`）的着色。
        delete cssObject.width
        delete cssObject.height
        delete cssObject.color
      },
    }),
  ],

  safelist: [...ICON_SAFELIST],

  preprocess: [(matcher) => (RESERVED_NON_UNO_TOKENS.has(matcher) ? '' : matcher)],

  outputToCssLayers: {
    cssLayerName: (layer) => {
      if (layer === 'properties' || layer === 'theme') return null
      if (layer === 'shortcuts' || layer === 'icons') return 'components'
      return 'utilities'
    },
  },

  extendTheme: (theme) => ({
    ...theme,
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      paper: {
        0: 'var(--paper-0)',
        1: 'var(--paper-1)',
        2: 'var(--paper-2)',
      },
      ink: {
        0: 'var(--ink-0)',
        1: 'var(--ink-1)',
        2: 'var(--ink-2)',
      },
      accent: {
        DEFAULT: 'var(--accent)',
        strong: 'var(--accent-strong)',
        soft: 'var(--accent-soft)',
        contrast: 'var(--accent-contrast)',
      },
      stamp: {
        accent: 'var(--stamp-accent-bg)',
      },
      line: {
        DEFAULT: 'var(--line)',
        strong: 'var(--line-strong)',
      },
      success: 'var(--success)',
      warning: 'var(--warning)',
      amber: 'var(--amber)',
      danger: {
        DEFAULT: 'var(--danger)',
        soft: 'var(--danger-soft)',
      },
      reader: {
        bg: 'var(--reader-bg)',
        page: 'var(--reader-page-bg)',
        ink: 'var(--reader-ink)',
        muted: 'var(--reader-muted)',
        accent: 'var(--reader-accent)',
        warning: 'var(--reader-warning)',
        line: 'var(--reader-line)',
        'line-strong': 'var(--reader-line-strong)',
        'line-soft': 'var(--reader-line-soft)',
        surface: 'var(--reader-surface)',
        'surface-strong': 'var(--reader-surface-strong)',
        'surface-hover': 'var(--reader-surface-hover)',
        scrim: 'var(--reader-scrim)',
        'scrim-soft': 'var(--reader-scrim-soft)',
        'scrim-strong': 'var(--reader-scrim-strong)',
        backdrop: 'var(--reader-backdrop)',
      },
    },
    spacing: {
      DEFAULT: '0.25rem',
      'fluid-5': 'var(--space-5)',
      'fluid-6': 'var(--space-6)',
      'fluid-8': 'var(--space-8)',
      'fluid-10': 'var(--space-10)',
      'fluid-12': 'var(--space-12)',
      'fluid-16': 'var(--space-16)',
      'badge-x': 'var(--space-badge-x)',
      'badge-y': 'var(--space-badge-y)',
      page: 'var(--page-pad)',
      'control-xs': 'var(--control-xs)',
      'control-sm': 'var(--control-sm)',
      'control-md': 'var(--control-md)',
      'control-lg': 'var(--control-lg)',
      'header-h': 'var(--header-h)',
      'reader-chrome': 'var(--reader-chrome-h)',
      content: 'var(--content-width)',
    },
    font: {
      display: 'var(--font-display)',
      body: 'var(--font-body)',
      mono: 'var(--font-mono)',
    },
    text: Object.fromEntries(TEXT_SIZE_TOKENS.map((k) => [k, { fontSize: `var(--text-${k})` }])),
    leading: {
      none: '1',
      tight: 'var(--leading-tight)',
      snug: 'var(--leading-snug)',
      normal: 'var(--leading-normal)',
      relaxed: 'var(--leading-relaxed)',
      body: 'var(--leading-body)',
    },
    radius: {
      // 注：`rounded-full` 由 presetWind4 内置直接输出 `calc(infinity * 1px)`，无需在 theme.radius 重复声明
      none: '0',
      1: 'var(--radius-1)',
      2: 'var(--radius-2)',
      3: 'var(--radius-3)',
      4: 'var(--radius-4)',
      pill: 'var(--radius-pill)',
    },
    shadow: {
      none: 'none',
      1: 'var(--shadow-1)',
      2: 'var(--shadow-2)',
      3: 'var(--shadow-3)',
    },
    ease: {
      out: 'var(--ease-out)',
      spring: 'var(--ease-spring)',
      progress: 'var(--ease-progress)',
    },
    default: {
      ...theme.default,
      transition: {
        duration: 'var(--duration-1)',
        timingFunction: 'var(--ease-out)',
      },
    },
    breakpoint: {
      wide: '1800px',
    },
  }),

  variants: MEDIA_VARIANTS.map(([name, query, parentOrder]) => ({
    name,
    match: (matcher) =>
      matcher.startsWith(`${name}:`)
        ? {
            matcher: matcher.slice(name.length + 1),
            handle: (input, next) =>
              next({
                ...input,
                parent: `${input.parent ? `${input.parent} $$ ` : ''}@media ${query}`,
                parentOrder,
              }),
          }
        : undefined,
  })),

  rules: [
    // 无斜杠字阶仅设 `font-size`，规避 Wind4 未定义 `--text-*-lineHeight` 触发 CSS IACVT 破坏行高；
    // 带斜杠如 `text-xl/tight` 保持走 Wind4 内置规则。
    [TEXT_SIZE_RULE_RE, ([, key]) => (key ? { 'font-size': `var(--text-${key})` } : undefined)],
    // Wind4 原生 `duration-(.+)` 仅走 `h.time()` 不读取 `theme.duration`，保留极简规则对齐 `--duration-1..3`
    [
      DURATION_RULE_RE,
      ([, n]) =>
        n
          ? {
              '--un-duration': `var(--duration-${n})`,
              'transition-duration': `var(--duration-${n})`,
            }
          : undefined,
    ],
    [Z_INDEX_RULE_RE, ([, key]) => (key ? { 'z-index': `var(--z-${key})` } : undefined)],
  ],

  shortcuts: {
    'flex-between': 'flex items-center justify-between',
    'paper-card': 'border border-line rounded-2 bg-paper-1',
  },

  blocklist: [
    [
      /(?:^|:)(?:!|important:)|!$/,
      {
        message:
          '严禁在 UnoCSS 工具类中使用 `!` / `important:` 修饰符，应通过 `@layer` 层序解决覆盖',
      },
    ],
    [
      /^bg-(?:(?:gradient|linear|radial|conic)(?:-|$)|\[(?:repeating-)?(?:linear|radial|conic)-gradient\()/i,
      { message: 'DESIGN_NOTES §1.2 禁任意渐变原子类，纸间背景渐变须留在 scoped 或 main.css' },
    ],
    [
      /^backdrop-blur/,
      { message: 'DESIGN_NOTES §1.2 严禁卡片/浮层滥用毛玻璃，暗室磨砂统一走 .reader-glass' },
    ],
    [
      BLOCKED_BOX_SPACING_RE,
      { message: '大号盒模型间距请使用流体令牌 fluid-5/6/8/10/12/16，禁用非令牌线性数值' },
    ],
    [
      BLOCKED_ROUNDED_RE,
      { message: '圆角仅允许 rounded-1..4 / rounded-pill / rounded-full / rounded-none' },
    ],
    [
      BLOCKED_ARBITRARY_COLOR_RE,
      { message: '严禁绕过 tokens.css 编写硬编码颜色任意值，请使用令牌或 var(--*)' },
    ],
    [
      BLOCKED_ARBITRARY_LENGTH_RE,
      {
        message:
          '严禁绕过 tokens.css 编写纯字面 px/rem 间距、字号或圆角魔法值（允许 clamp()/calc()/var() 公式）',
      },
    ],
    [
      (selector) => RAW_UNO_ICON_RE.test(selector) && !ICON_SAFELIST_SET.has(selector),
      {
        message:
          '严禁绕过 src/components/icons/index.ts 单源注册表编写未登记或带变体/模式的 i-* 图标类名',
      },
    ],
  ],
})
