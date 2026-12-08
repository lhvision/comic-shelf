/**
 * @file uno.config.ts
 * @description 纸间 · Paper Room UnoCSS 混合方案（方案 B / S1-fluid）配置。
 *
 * 设计契约：
 * - 基于 `presetWind4`（Tailwind v4 语义），关闭内置 reset 并由 `src/styles/main.css` `@layer reset`
 *   统一提供 `border-width: 0; border-style: solid;`，使 `border` / `border-t` / `border-dashed` / `border-0`
 *   完全走 `presetWind4` 原生规则；
 * - 仅面向 `.vue` 流水线并关闭默认全文件盲扫，改用 `vue-template-class-only` 提取器，排除 `?vue&type=script/style`
 *   及 `?raw/?url` 子请求，只从 `<template>`（含 `?vue&type=template` 片段）静态 `class` 与 `:class` 静态字面量提取词元，
 *   跳过 `<script>`、`<style>`、HTML 注释与非 class 属性；
 * - 通过 `extendTheme` 整表替换色板、间距、字体、字阶、行高、圆角、阴影、缓动与断点，100% 映射 `src/styles/tokens.css`，
 *   清零默认 Tailwind 魔法色板，从引擎层杜绝 AI Slop；
 * - 通过 `preflights.theme.process` 过滤与 `tokens.css` 同名的自引用变量（如 `--font-mono: var(--font-mono)`），
 *   避免生成循环自定义属性导致全局令牌失效；
 * - 通过 `preprocess` 排除 `main.css` 单源管理的共享类名与 `:class` 中的业务语义冲突词元；
 * - Spacing 采用 S1-fluid 策略：`0..4` 线性 4pt 等价 `--space-0..4`；`w-/h-/size-/min-* /max-*` 线性尺寸放行；
 *   大号盒模型间距强制使用流体令牌 `fluid-5..16`（经 `blocklist` 拦截 `p/m/gap` ≥5 的正负整数与小数）；
 * - 通过 `outputToCssLayers` 对接 `main.css` 的 `@layer reset, base, components, utilities;` 四层级联。
 */

import { defineConfig, presetWind4, type Extractor, type PresetWind4Theme } from 'unocss'

const SCRIPT_OR_STYLE_BLOCK_RE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi
const TEMPLATE_BLOCK_RE = /<template\b[^>]*>([\s\S]*)<\/template>/
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g
const STATIC_CLASS_ATTR_RE = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const DYNAMIC_CLASS_ATTR_RE = /(?:^|\s)(?::|v-bind:)class\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const QUOTED_LITERAL_RE = /'([^'\\]*)'|"([^"\\]*)"/g
const TEMPLATE_LITERAL_RE = /`([^`\\]*)`/g
const TEMPLATE_INTERP_TOKEN_RE = /\S*\$\{[^}]*\}\S*/g
const UNQUOTED_OBJ_KEY_RE = /(?:[{,]\s*)([A-Za-z_][\w-]*)\s*(?=:)/g
const COMPARISON_PREFIX_RE = /(?:===?|!==?)\s*$/
const VUE_TEMPLATE_QUERY_RE = /[?&]type=template\b/
const VUE_IGNORED_QUERY_RE = /[?&](?:type=(?!template\b)|(?:raw|url)(?:&|$))/

/**
 * 从 Vue SFC `<template>`（或 `?vue&type=template` 原始模板片段）中提取静态 `class` 与 `:class` / `v-bind:class` 静态字面量词元。
 * 先剥离 `<script>`、`<style>` 与 HTML 注释（含顶层注释包裹的 `<template>`），再定位最外层 `<template>...</template>`，
 * 跳过非 class 属性（如 `data-class`、`focus-blur`、SVG `d="..."`）及 `===`/`!==` 比较右值；
 * 支持动态 `:class` 的数组、三元、对象引号/无引号键与反引号模板中的静态词元。
 *
 * @param source Vue SFC 完整源码，或 `?vue&type=template` 子请求的原始模板内容
 * @param isTemplateFragment 是否已是剥离外层 `<template>` 标签的模板片段
 * @returns 候选 class 词元列表
 */
export function extractVueTemplateClasses(source: string, isTemplateFragment = false): string[] {
  const clean = isTemplateFragment
    ? source.replace(HTML_COMMENT_RE, '')
    : (TEMPLATE_BLOCK_RE.exec(
        source.replace(SCRIPT_OR_STYLE_BLOCK_RE, '').replace(HTML_COMMENT_RE, ''),
      )?.[1] ?? '')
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
 * 保留给 `src/styles/main.css` 单源管理或在 `:class` 内易被 Wind4 误拆分的最小词元集。
 * 在 `preprocess` 阶段跳过生成，防止覆盖 `.container` / `.scrollbar-thin` 或将 `is-active-filter` 误拆为 `:is(:active) filter`。
 */
const RESERVED_NON_UNO_TOKENS = new Set([
  'container',
  'truncate',
  'line-clamp-1',
  'line-clamp-2',
  'line-clamp-3',
  'scrollbar-none',
  'scrollbar-thin',
  'is-active-filter',
])

/** 纸间响应式与交互能力自定义媒体查询变体表 */
const MEDIA_VARIANTS: ReadonlyArray<readonly [name: string, query: string]> = [
  ['max-xs', '(width <= 480px)'],
  ['max-sm', '(width <= 680px)'],
  ['max-md', '(width <= 960px)'],
  ['hover-only', '(hover: hover)'],
  ['coarse', '(pointer: coarse)'],
]

export default defineConfig<PresetWind4Theme>({
  content: {
    pipeline: {
      include: [/\.vue(?:$|\?)/],
      exclude: [VUE_IGNORED_QUERY_RE],
    },
  },

  extractorDefault: false,
  extractors: [vueTemplateClassExtractor],

  presets: [
    presetWind4({
      dark: 'media',
      preflights: {
        reset: false,
        theme: {
          mode: 'on-demand',
          process: (entry) => {
            if (typeof entry[1] === 'string' && entry[1].trim() === `var(${entry[0]})`) {
              entry[1] = undefined
            }
          },
        },
        property: true,
      },
    }),
  ],

  preprocess: [(matcher) => (RESERVED_NON_UNO_TOKENS.has(matcher) ? '' : matcher)],

  outputToCssLayers: {
    cssLayerName: (layer) => {
      if (layer === 'properties' || layer === 'theme') return null
      if (layer === 'shortcuts') return 'components'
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
    text: {
      caption: { fontSize: 'var(--text-caption)' },
      xs: { fontSize: 'var(--text-xs)' },
      sm: { fontSize: 'var(--text-sm)' },
      md: { fontSize: 'var(--text-md)' },
      lg: { fontSize: 'var(--text-lg)' },
      xl: { fontSize: 'var(--text-xl)' },
      '2xl': { fontSize: 'var(--text-2xl)' },
      '3xl': { fontSize: 'var(--text-3xl)' },
    },
    leading: {
      none: '1',
      tight: 'var(--leading-tight)',
      snug: 'var(--leading-snug)',
      normal: 'var(--leading-normal)',
      relaxed: 'var(--leading-relaxed)',
      body: 'var(--leading-body)',
    },
    radius: {
      none: '0',
      1: 'var(--radius-1)',
      2: 'var(--radius-2)',
      3: 'var(--radius-3)',
      4: 'var(--radius-4)',
      pill: 'var(--radius-pill)',
      full: '50%',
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
    breakpoint: {
      wide: '1800px',
    },
  }),

  variants: MEDIA_VARIANTS.map(([name, query]) => ({
    name,
    order: -1,
    match: (matcher) =>
      matcher.startsWith(`${name}:`)
        ? { matcher: matcher.slice(name.length + 1), parent: `@media ${query}` }
        : undefined,
  })),

  rules: [
    // 无斜杠字阶仅设 `font-size`，规避 Wind4 未定义 `--text-*-lineHeight` 触发 CSS IACVT 破坏行高；
    // 带斜杠如 `text-xl/tight` 保持走 Wind4 内置规则。
    [
      /^text-(caption|xs|sm|md|lg|xl|2xl|3xl)$/,
      ([, key]) => (key ? { 'font-size': `var(--text-${key})` } : undefined),
    ],
    // Wind4 原生 `duration-(.+)` 仅走 `h.time()` 不读取 `theme.duration`，保留极简规则对齐 `--duration-1..3`
    [
      /^(?:transition-)?duration-([123])$/,
      ([, n]) =>
        n
          ? {
              '--un-duration': `var(--duration-${n})`,
              'transition-duration': `var(--duration-${n})`,
            }
          : undefined,
    ],
    [
      /^z-(base|card-stamp|nav|back-to-top|dropdown|header|tooltip|popover|toast|banner|modal|gate)$/,
      ([, key]) => (key ? { 'z-index': `var(--z-${key})` } : undefined),
    ],
  ],

  shortcuts: {
    'flex-center': 'flex items-center justify-center',
    'flex-between': 'flex items-center justify-between',
    'stack-2': 'flex flex-col gap-2',
    'stack-3': 'flex flex-col gap-3',
    'stack-4': 'flex flex-col gap-4',
    'paper-card': 'border border-line rounded-2 bg-paper-1',
  },

  blocklist: [
    [
      /^(?:bg|text|border|outline|ring)-\[(?:#|rgb|hsl|oklch)/i,
      { message: '严禁硬编码颜色魔法值，请使用 tokens.css 映射色阶' },
    ],
    [
      /^bg-(?:gradient|linear|radial|conic)(?:-|$)/,
      { message: 'DESIGN_NOTES §1.2 禁任意渐变原子类，纸间背景渐变须留在 scoped 或 main.css' },
    ],
    [
      /^backdrop-blur/,
      { message: 'DESIGN_NOTES §1.2 严禁卡片/浮层滥用毛玻璃，暗室磨砂统一走 .reader-glass' },
    ],
    [
      /^-?(?:p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|gap|gap-x|gap-y)-?(?:[5-9]|[1-9]\d+)(?:\.\d+)?$/,
      { message: '大号盒模型间距请使用流体令牌 fluid-5/6/8/10/12/16，禁用非令牌线性数值' },
    ],
    [
      /^rounded-(?:xs|sm|md|lg|xl|2xl|3xl)$/,
      { message: '圆角仅允许 rounded-1..4 / rounded-pill / rounded-full / rounded-none' },
    ],
  ],
})
