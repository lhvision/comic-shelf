/**
 * @file UnoGovernance.spec.ts
 * @description 纸间 · Paper Room UnoCSS 方案 B（S1-fluid）架构治理守卫单测。
 *
 * 五项核心守卫：
 * 1. 全仓 `src/**\/*.vue` `<template>` 静态 `class` / `:class` 防 Slop 扫描（0 blocklist、0 `!` important、0 魔法任意值、0 未生成默认色板、0 模板裸写 `i-*`）；
 * 2. Token 单源一致性守卫（`uno.config.ts` 中全部 `var(--*)` 均真实定义于 `src/styles/tokens.css`）；
 * 3. 核心生成与提取器回归断言（原生 Wind4 border、字阶无 IACVT、流体间距、响应式与交互变体、`duration-1`、0 循环变量、跳过非 class 内容）；
 * 4. 图标单源注册表守卫（`src/components/icons/index.ts` 全量登记图标均归属 `ph` 短横线命名、且经 `presetIcons` 真实生成 `@layer components` 纯 CSS 遮罩）；
 * 5. 反向/正向用例守卫，确保门禁规则自身无静默失灵。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { createGenerator, type UnoGenerator } from 'unocss'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { ICON_REGISTRY, ICON_SAFELIST } from '@/components/icons'
import unoConfig, {
  DURATION_TOKENS,
  extractVueTemplateClasses,
  RAW_UNO_ICON_RE,
  TEXT_SIZE_TOKENS,
  Z_INDEX_TOKENS,
} from '../../uno.config'

/** 已被 `uno.config.ts` 清空的 Tailwind 默认色板（含 `b-` / 方向边框别名与任意透明度，用于检出未生成样式的 AI 惯性色阶） */
const DEFAULT_TAILWIND_COLOR_RE =
  /^(?:bg|text|(?:border|b)(?:-(?:[xytrblse]|block|inline|[bi][se]))?|outline|ring|fill|stroke|from|via|to|decoration|accent|caret)-(?:black|white|(?:slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|light|dark)(?:-\d{2,3})?)(?:\/(?:\d+|\[[^\]]+\]))?$/

/** 检测循环自定义属性声明（如 `--font-mono: var(--font-mono)`） */
const CIRCULAR_CSS_VAR_RE = /(--[a-z0-9-]+)\s*:\s*var\(\s*\1\s*\)/i

/**
 * 递归收集目录下全部 `.vue` 文件（排除 `__tests__`）。
 *
 * @param dir 目录绝对路径
 * @returns 排序后的 `.vue` 绝对路径列表
 */
function collectVueFiles(dir: string): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue
      results.push(...collectVueFiles(full))
    } else if (entry.isFile() && entry.name.endsWith('.vue')) {
      results.push(full)
    }
  }
  return results.sort((a, b) => a.localeCompare(b))
}

/**
 * 剥离变体前缀（如 `max-sm:hover:p-6` -> `p-6`），保留方括号/圆括号内部冒号不被误切。
 *
 * @param token 原始 class 词元
 * @returns 剥离变体后的主体词元
 */
function stripVariantPrefixes(token: string): string {
  let depth = 0
  let lastColon = -1
  for (let i = 0; i < token.length; i++) {
    const ch = token[i]
    if (ch === '[' || ch === '(') depth++
    else if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1)
    else if (ch === ':' && depth === 0) lastColon = i
  }
  return lastColon === -1 ? token : token.slice(lastColon + 1)
}

/**
 * 校验单个 class 词元是否触发 UnoCSS 防 Slop 门禁。
 * `blocklist` 规则单源收敛于 `uno.config.ts`（覆盖 `!`/`important:`、渐变、毛玻璃、非流体盒间距、非令牌圆角与魔法任意值），
 * 此处额外守卫已清空的默认 Tailwind 色板（防止写出静默不生成样式的色阶）。
 *
 * @param uno UnoCSS 生成器实例
 * @param token 待检词元
 * @returns 违规原因描述；合规返回 `null`
 */
async function checkUnoToken(uno: UnoGenerator, token: string): Promise<string | null> {
  if (RAW_UNO_ICON_RE.test(token)) {
    return '[raw-icon] 严禁在 `.vue` `<template>` 直接编写裸 `i-*` 图标类名，请统一通过 `<AppIcon>` 或 `<AppButton icon>` 消费单源图标注册表'
  }

  const bare = stripVariantPrefixes(token)

  const blocked = uno.getBlocked(token) ?? (bare !== token ? uno.getBlocked(bare) : undefined)
  if (blocked) {
    const meta = blocked[1]
    const msg =
      typeof meta?.message === 'function'
        ? meta.message(token)
        : (meta?.message ?? '命中 uno.config.ts blocklist')
    return `[blocklist] ${msg}`
  }

  if (DEFAULT_TAILWIND_COLOR_RE.test(bare)) {
    const parsed = await uno.parseToken(token)
    if (!parsed || parsed.length === 0) {
      return '[ungenerated-color] 疑似未映射的 Tailwind 默认色板类名（不会生成样式），请改用 tokens.css 映射色阶'
    }
  }

  return null
}

/**
 * 解析 `src/styles/tokens.css` 中定义的全部 `--*` 令牌名称。
 *
 * @param css `tokens.css` 原文
 * @returns 已定义的 CSS 自定义属性名集合
 */
function parseDefinedTokens(css: string): Set<string> {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const defined = new Set<string>()
  for (const m of withoutComments.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)) {
    if (m[1]) defined.add(m[1])
  }
  for (const m of withoutComments.matchAll(/@property\s+(--[a-z0-9-]+)/g)) {
    if (m[1]) defined.add(m[1])
  }
  return defined
}

describe('UnoCSS 方案 B 架构治理守卫', () => {
  let sharedUno: UnoGenerator

  beforeAll(async () => {
    sharedUno = await createGenerator(unoConfig)
  })

  it('全仓 src/**/*.vue <template> 静态 class 与 :class 满足 0 违规门禁', async () => {
    const cwd = process.cwd()
    const files = collectVueFiles(resolve(cwd, 'src'))
    expect(files.length).toBeGreaterThan(0)

    const violations: string[] = []

    for (const file of files) {
      const rel = relative(cwd, file)
      const source = readFileSync(file, 'utf8')
      for (const token of new Set(extractVueTemplateClasses(source))) {
        const reason = await checkUnoToken(sharedUno, token)
        if (reason) {
          violations.push(`${rel} "${token}" ${reason}`)
        }
      }
    }

    expect(violations).toEqual([])
  })

  it('uno.config.ts 引用的全部 var(--*) 令牌均真实存在于 src/styles/tokens.css（防双源漂移）', async () => {
    const cwd = process.cwd()
    const tokensCss = readFileSync(resolve(cwd, 'src/styles/tokens.css'), 'utf8')
    const configSource = readFileSync(resolve(cwd, 'uno.config.ts'), 'utf8')
    const definedTokens = parseDefinedTokens(tokensCss)
    expect(definedTokens.size).toBeGreaterThan(50)

    // 剥离块/行注释后核查所有字面 var(--*) 引用
    const strippedConfig = configSource
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|\s)\/\/.*$/gm, '$1')
    const referenced = new Set<string>()
    for (const m of strippedConfig.matchAll(/var\(\s*(--[a-z0-9-]+)\s*\)/g)) {
      if (m[1]) referenced.add(m[1])
    }

    // 同步覆盖动态规则（与 uno.config.ts 导出清单单源对齐，防漏检）
    const dynamicRuleTokens = [
      ...TEXT_SIZE_TOKENS.map((k) => `text-${k}`),
      ...DURATION_TOKENS.map((n) => `duration-${n}`),
      ...Z_INDEX_TOKENS.map((k) => `z-${k}`),
    ]
    const { css } = await sharedUno.generate(dynamicRuleTokens, {
      preflights: false,
      safelist: false,
    })
    for (const m of css.matchAll(/var\(\s*(--[a-z0-9-]+)\s*\)/g)) {
      const name = m[1]
      if (name && !name.startsWith('--un-') && !name.startsWith('--default-')) {
        referenced.add(name)
      }
    }

    expect(referenced.size).toBeGreaterThan(60)
    const missing = Array.from(referenced)
      .filter((name) => !definedTokens.has(name))
      .sort()
    expect(missing).toEqual([])
  })

  it('核心规则生成回归与 vue-template-class-only 提取器精准度守卫', async () => {
    // 使用独立生成器隔离 preflights 主题依赖追踪，确保 :root 与 @property 断言不受前置用例影响
    const uno = await createGenerator(unoConfig)
    expect(uno.config.extractors.map((e) => e.name)).toEqual(['vue-template-class-only'])
    expect(uno.config.separators).toEqual([':'])

    const { css, matched } = await uno.generate(
      [
        'border',
        'border-t',
        'border-dashed',
        'border-0',
        'paper-card',
        'text-caption',
        'max-sm:text-caption',
        'text-xl',
        'text-xl/tight',
        'leading-none',
        'p-fluid-5',
        'w-6',
        'max-h-70',
        'hover-only:hover:text-accent',
        'max-md:p-4',
        'max-sm:p-2',
        'max-xs:p-1',
        'max-sm:flex-col',
        'dark:text-ink-0',
        'dark:max-sm:bg-paper-1',
        'max-sm:hover-only:hover:text-accent',
        'max-sm:pointer-coarse:min-h-control-sm',
        'transition-colors',
        'duration-1',
        'font-mono',
        'leading-tight',
        'rounded-2',
        'shadow-1',
        'ease-out',
        'is-active-filter',
      ],
      { safelist: false },
    )

    // 1. 原生 Wind4 border 规则与 paper-card shortcut
    expect(css).toMatch(/\.border\{border-width:1px;\}/)
    expect(css).toMatch(/\.border-t\{border-top-width:1px;\}/)
    expect(css).toMatch(/\.border-dashed\{--un-border-style:dashed;border-style:dashed;\}/)
    expect(css).toMatch(/\.border-0\{border-width:0px;\}/)
    expect(css).toMatch(/@layer components\{[\s\S]*\.paper-card\{border-width:1px;/)
    expect(css).toContain('var(--line)')
    expect(css).toContain('var(--paper-1)')
    expect(css).toContain('var(--radius-2)')

    // 2. 字阶仅设纯 font-size（不隐式附带 font-size-adjust 二次缩字、无 IACVT 行高）；带斜杠走 Wind4 原生行高
    expect(css).toMatch(/\.text-caption\{font-size:var\(--text-caption\);\}/)
    expect(css).not.toContain('font-size-adjust')
    expect(css).toMatch(
      /@media \(width <= 680px\)\{[\s\S]*\.max-sm\\:text-caption\{font-size:var\(--text-caption\);\}/,
    )
    expect(css).toMatch(/\.text-xl\{font-size:var\(--text-xl\);\}/)
    expect(css).not.toContain('--text-xl-lineHeight')
    expect(css).toContain('--text-xl-fontSize: var(--text-xl)')
    expect(css).toMatch(
      /\.text-xl\\\/tight\{font-size:var\(--text-xl-fontSize\);line-height:var\(--leading-tight\);\}/,
    )
    expect(css).toMatch(/\.leading-none\{[^}]*line-height:var\(--leading-none\)/)

    // 3. S1-fluid 间距、线性尺寸、桌面优先断点顺序（960 -> 680 -> 480）与复合 @media 变体保真
    expect(css).toMatch(/\.p-fluid-5\{padding:var\(--spacing-fluid-5\);\}/)
    expect(css).toContain('--spacing-fluid-5: var(--space-5)')
    expect(css).toMatch(/\.w-6\{width:calc\(var\(--spacing\) \* 6\);\}/)
    expect(css).toMatch(/\.max-h-70\{max-height:calc\(var\(--spacing\) \* 70\);\}/)
    expect(css).toMatch(
      /@media \(hover: hover\)\{[\s\S]*\.hover-only\\:hover\\:text-accent:hover\{color:[^}]*var\(--accent\)/,
    )
    expect(css).toMatch(
      /@media \(width <= 680px\)\{[\s\S]*\.max-sm\\:flex-col\{flex-direction:column;\}/,
    )
    expect(css).toMatch(
      /@media \(prefers-color-scheme:\s*dark\)\{[\s\S]*\.dark\\:text-ink-0\{color:/,
    )
    const idxMd = css.indexOf('.max-md\\:p-4')
    const idxSm = css.indexOf('.max-sm\\:p-2')
    const idxXs = css.indexOf('.max-xs\\:p-1')
    expect(idxMd).toBeGreaterThan(-1)
    expect(idxSm).toBeGreaterThan(idxMd)
    expect(idxXs).toBeGreaterThan(idxSm)
    expect(css).toMatch(
      /@media \(prefers-color-scheme:\s*dark\)\{@media \(width <= 680px\)\{[\s\S]*\.dark\\:max-sm\\:bg-paper-1\{/,
    )
    expect(css).toMatch(
      /@media \(width <= 680px\)\{@media \(hover: hover\)\{[\s\S]*\.max-sm\\:hover-only\\:hover\\:text-accent:hover\{/,
    )
    expect(css).toMatch(
      /@media \(width <= 680px\)\{@media \(pointer: coarse\)\{[\s\S]*\.max-sm\\:pointer-coarse\\:min-h-control-sm\{/,
    )

    // 4. 动效默认过渡对齐 tokens.css（不回退 Tailwind 150ms）与 duration-1 协同；separators 锁死 ':' 后无误拆
    expect(css).toContain('--default-transition-duration: var(--duration-1)')
    expect(css).toContain('--default-transition-timingFunction: var(--ease-out)')
    expect(css).not.toContain('150ms')
    expect(css).toMatch(/\.transition-colors\{[^}]*transition-duration:var\(--un-duration,/)
    expect(css).toMatch(
      /\.duration-1\{--un-duration:var\(--duration-1\);transition-duration:var\(--duration-1\);\}/,
    )
    expect(matched).not.toContain('is-active-filter')

    // 5. 0 循环自定义属性（如 `--font-mono: var(--font-mono)`）
    expect(css).not.toMatch(CIRCULAR_CSS_VAR_RE)

    // 6. 提取器跳过 <script>、<style>、顶层/内部注释（含注释中的 <script>）、data-class、focus-blur、SVG d 与 === 比较值，
    //    精准提取换行 class、嵌套 <template #slot>、转义引号字面量、多行 :class 与 ?vue&type=template 片段
    const syntheticSfc = [
      '<!-- note: <script> inside comment before template must not swallow template -->',
      '<!-- <template><div class="bg-danger">commented-root</div></template> -->',
      '<template>',
      '  <!-- <div class="text-danger bg-accent">commented</div> -->',
      '  <img-auto-parallax',
      '    focus-blur="0.2"',
      '    data-class="text-warning"',
      '    :data-class="\'bg-warning\'"',
      '    class="border border-line"',
      '  >',
      '    <svg viewBox="0 0 24 24"><path d="M10 10 L20 20" /></svg>',
      '  </img-auto-parallax>',
      '  <template #slot>',
      '    <div',
      '      :class="[',
      "        ok ? 'gap-2' : 'gap-3',",
      "        cond && 'ml-1',",
      "        label === 'don\\'t' ? 'inline-flex' : 'block',",
      "        { hidden: !open, 'max-sm:flex-col': narrow, 'text-accent': mode === 'grid', 'is-active-filter': active },",
      '        `flex ${extra}`,',
      '      ]"',
      '    />',
      '  </template>',
      '</template>',
      '<script setup lang="ts">',
      "const decoy = '<!-- p-4 text-accent border-dashed </template>'",
      '</script>',
      '<style scoped>.foo { content: "mt-4"; }</style>',
    ].join('\n')

    const extracted = await uno.generate(syntheticSfc, {
      id: 'Synthetic.vue',
      preflights: false,
      safelist: false,
    })
    expect(extracted.matched).toContain('border')
    expect(extracted.matched).toContain('border-line')
    expect(extracted.matched).toContain('gap-2')
    expect(extracted.matched).toContain('gap-3')
    expect(extracted.matched).toContain('ml-1')
    expect(extracted.matched).toContain('inline-flex')
    expect(extracted.matched).toContain('block')
    expect(extracted.matched).toContain('hidden')
    expect(extracted.matched).toContain('max-sm:flex-col')
    expect(extracted.matched).toContain('text-accent')
    expect(extracted.matched).toContain('flex')
    expect(extracted.matched).not.toContain('focus-blur')
    expect(extracted.matched).not.toContain('is-active-filter')
    expect(extracted.matched).not.toContain('p-4')
    expect(extracted.matched).not.toContain('border-dashed')
    expect(extracted.matched).not.toContain('text-danger')
    expect(extracted.matched).not.toContain('bg-danger')
    expect(extracted.matched).not.toContain('text-warning')
    expect(extracted.matched).not.toContain('bg-warning')
    expect(extracted.matched).not.toContain('grid')
    expect(extracted.matched).not.toContain('mt-4')
    expect(extracted.css).not.toContain('focus-blur')

    // 7. Vite Vue 子请求边界：?vue&type=script / style / raw 严格跳过，?vue&type=template 片段正常提取
    const scriptSub = await uno.generate(
      `const s = '<template><div class="bg-danger"></div></template>'`,
      {
        id: 'Synthetic.vue?vue&type=script&setup=true&lang.ts',
        preflights: false,
        safelist: false,
      },
    )
    expect([...scriptSub.matched]).toEqual([])

    const styleSub = await uno.generate('.a { content: "class=\\"bg-danger\\""; }', {
      id: 'Synthetic.vue?vue&type=style&index=0&scoped=abc&lang.css',
      preflights: false,
      safelist: false,
    })
    expect([...styleSub.matched]).toEqual([])

    const templateSub = await uno.generate('<div class="px-2 mt-1" :class="[\'flex\']" />', {
      id: 'Synthetic.vue?vue&type=template&lang.js',
      preflights: false,
      safelist: false,
    })
    expect(templateSub.matched).toContain('px-2')
    expect(templateSub.matched).toContain('mt-1')
    expect(templateSub.matched).toContain('flex')

    // 8. Vapor SFC (<template vapor>) 正常提取，且 UnoCSS @property 均带 --un- 前缀不与 tokens.css 冲突
    const vaporRes = await uno.generate(
      '<template vapor>\n  <a class="page-tile flex" />\n</template>',
      {
        id: 'PageTile.vue',
        preflights: false,
        safelist: false,
      },
    )
    expect(vaporRes.matched).toContain('flex')
    const unoProperties = [...css.matchAll(/@property\s+(--[a-z0-9-]+)/g)].map((m) => m[1])
    expect(unoProperties.length).toBeGreaterThan(0)
    expect(unoProperties.every((name) => name?.startsWith('--un-'))).toBe(true)
  })

  it('反向用例精准拦截违规词元（含引擎级阻断），正向用例零误报放行', async () => {
    const shouldBlock = [
      'bg-gray-500',
      'bg-gray-500/[0.5]',
      'b-gray-500',
      'border-t-gray-500',
      'bg-[#fff]',
      'fill-[#fff]',
      'b-[#fff]',
      'border-t-[#fff]',
      'bg-[rgba(0,0,0,0.5)]',
      'shadow-[0_0_1em_rgba(0,0,0,0.5)]',
      'bg-[linear-gradient(to_right,purple,blue)]',
      'bg-[radial-gradient(circle,red,blue)]',
      'p-6',
      'p-06',
      '-m-6',
      'p-5.5',
      'pa-6',
      'ma-6',
      'p-block-6',
      'pbs-6',
      'gap-row-6',
      'space-x-6',
      '!p-2',
      'p-2!',
      'hover:!p-2',
      'max-sm:!hover:p-2',
      'important:p-2',
      'hover:important:p-2',
      'max-sm:p-6',
      'rounded-lg',
      'rounded-4xl',
      'rounded-5',
      'rounded-t-lg',
      'rd-lg',
      'backdrop-blur-md',
      'bg-linear-to-r',
      'bg-radial',
      'bg-conic',
      'p-[13px]',
      '-m-[13px]',
      'p-[13px_17px]',
      'text-[15px]',
      'text-[15px]/tight',
      'rounded-[10px]',
      'bg-[#fff]/50',
      'shadow-[0_0_0_1px_#000]',
    ]
    const blockedResults = await Promise.all(
      shouldBlock.map(async (token) => ({
        token,
        reason: await checkUnoToken(sharedUno, token),
      })),
    )
    expect(blockedResults.filter((item) => item.reason === null)).toEqual([])

    // 引擎级双保险：即使脱离单测在 dev/build 中使用，上述违规词元及旧 `-` 变体也均生成 0 条规则
    const engineBlocked = await sharedUno.generate(
      [...shouldBlock, 'hover-p-6', 'important-p-2', 'hover-p-[13px]'],
      { preflights: false, safelist: false },
    )
    expect([...engineBlocked.matched]).toEqual([])

    // 模板级与引擎级图标双门禁：模板全量禁写裸 `i-*`（含已登记名）；引擎 blocklist 同步阻断未登记与带变体/模式的 `i-*`
    const unregisteredOrVariantIcons = [
      'i-ph-heart-duotone',
      'i-ph-airplane',
      'i-lucide-search',
      'hover:i-ph-x',
      'i-ph:x',
      'i-mdi:home',
      'i-ph-x?bg',
      'max-sm:i-ph-heart-fill?mask',
      'i-custom_set-home',
    ]
    const rawIconTokens = ['i-ph-x', 'i-ph-book-open-duotone', ...unregisteredOrVariantIcons]
    const rawIconResults = await Promise.all(
      rawIconTokens.map(async (token) => ({
        token,
        reason: await checkUnoToken(sharedUno, token),
      })),
    )
    expect(rawIconResults.every((item) => item.reason?.startsWith('[raw-icon]'))).toBe(true)

    const engineBlockedIcons = await sharedUno.generate(unregisteredOrVariantIcons, {
      preflights: false,
      safelist: false,
    })
    expect([...engineBlockedIcons.matched]).toEqual([])

    const allowedArbitraryTokens = [
      'border-[1.5px]',
      'outline-[2px]',
      'ring-[1px]',
      'shadow-[0_0_0_1px_var(--accent)]',
      'pb-[clamp(6rem,25dvh,16rem)]',
      'pt-[calc(var(--header-h)+1rem)]',
      'gap-[clamp(1rem,3vw,2rem)]',
    ]
    const shouldAllow = [
      'w-6',
      'max-h-70',
      'p-fluid-5',
      'bg-paper-1',
      'btn',
      'tracking-[0.04em]',
      'rounded-l-2',
      'rounded-l-none',
      'rounded-full',
      'text-caption',
      'max-sm:text-caption',
      'min-h-control-sm',
      'is-active-filter',
      ...allowedArbitraryTokens,
    ]
    const allowedResults = await Promise.all(
      shouldAllow.map(async (token) => ({
        token,
        reason: await checkUnoToken(sharedUno, token),
      })),
    )
    expect(allowedResults.filter((item) => item.reason !== null)).toEqual([])

    // 放行的边框宽度与合法 CSS 函数公式须在引擎层生成有效 CSS（无静默吞掉）
    const allowedGenerated = await sharedUno.generate(allowedArbitraryTokens, {
      preflights: false,
      safelist: false,
    })
    for (const token of allowedArbitraryTokens) {
      expect(allowedGenerated.matched).toContain(token)
    }
    expect(allowedGenerated.css).toContain('border-width:1.5px;')
    expect(allowedGenerated.css).toContain('outline-width:2px;')
    expect(allowedGenerated.css).toContain('calc(1px + var(--un-ring-offset-width))')
    expect(allowedGenerated.css).toContain('0 0 0 1px var(--un-shadow-color, var(--accent))')
    expect(allowedGenerated.css).toContain('padding-bottom:clamp(6rem,25dvh,16rem);')
    expect(allowedGenerated.css).toContain('padding-top:calc(var(--header-h) + 1rem);')
    expect(allowedGenerated.css).toContain('gap:clamp(1rem,3vw,2rem);')
  })

  it('图标单源注册表全量归属 Phosphor 短横线命名，且经 presetIcons 均生成 @layer components 遮罩规则', async () => {
    const entries = Object.entries(ICON_REGISTRY)
    expect(entries.length).toBeGreaterThanOrEqual(39)

    // 1. 严格锁定单一图标集（ph）与短横线命名（契合 separators: [':']），杜绝混用图标集
    for (const [, className] of entries) {
      expect(className).toMatch(/^i-ph-[a-z0-9-]+$/)
    }

    // 2. safelist 生成验证：每个已登记图标必须真实解析出非空 CSS 遮罩，防止拼写错误静默空白
    const { css, matched } = await sharedUno.generate('', {
      preflights: false,
      safelist: true,
    })
    for (const className of ICON_SAFELIST) {
      expect(matched).toContain(className)
      expect(css).toContain(`.${className}{`)
    }
    expect(css).toMatch(/@layer components\{[\s\S]*\.i-ph-book-open-duotone\{/)
    expect(css).toContain('mask:var(--un-icon) no-repeat')
    expect(css).toContain('background-color:currentColor')
    // 宽高由 AppIcon.vue `.app-icon` 托管，颜色由 `<span>` 原生继承；图标原子规则中不重复输出 width/height/color
    expect(css).not.toMatch(/\.i-ph-[a-z0-9-]+\{[^}]*(?:[;{])width:/)
    expect(css).not.toMatch(/\.i-ph-[a-z0-9-]+\{[^}]*(?:[;{])height:/)
    expect(css).not.toMatch(/\.i-ph-[a-z0-9-]+\{[^}]*(?:[;{])color:/)
  })

  it('Dockerfile 前端构建阶段须复制 uno.config.ts 且不被 .dockerignore 忽略', () => {
    const cwd = process.cwd()
    const dockerfile = readFileSync(resolve(cwd, 'Dockerfile'), 'utf8')
    const dockerignore = readFileSync(resolve(cwd, '.dockerignore'), 'utf8')

    expect(dockerfile).toMatch(/^RUN\s+vp\s+build\b/m)
    const buildStage = dockerfile.split(/^RUN\s+vp\s+build\b/m)[0] ?? ''
    expect(buildStage).toMatch(/^COPY\b.*\buno\.config\.ts\b/m)
    expect(dockerignore).not.toMatch(/^\/?uno\.config\.ts\s*$/m)
  })
})
