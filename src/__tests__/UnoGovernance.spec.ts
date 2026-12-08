/**
 * @file UnoGovernance.spec.ts
 * @description 纸间 · Paper Room UnoCSS 方案 B（S1-fluid）架构治理守卫单测。
 *
 * 四项核心守卫：
 * 1. 全仓 `src/**\/*.vue` `<template>` 静态 `class` / `:class` 防 Slop 扫描（0 blocklist、0 `!` important、0 魔法任意值、0 未生成默认色板）；
 * 2. Token 单源一致性守卫（`uno.config.ts` 中全部 `var(--*)` 均真实定义于 `src/styles/tokens.css`）；
 * 3. 核心生成与提取器回归断言（原生 Wind4 border、字阶无 IACVT、流体间距、响应式与交互变体、`duration-1`、0 循环变量、跳过非 class 内容）；
 * 4. 反向/正向用例守卫，确保门禁规则自身无静默失灵。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { createGenerator, type UnoGenerator } from 'unocss'
import { describe, expect, it } from 'vite-plus/test'
import unoConfig, { extractVueTemplateClasses } from '../../uno.config'

/** 已被 `uno.config.ts` 清空的 Tailwind 默认色板（用于检出未生成样式的 AI 惯性色阶） */
const DEFAULT_TAILWIND_COLOR_RE =
  /^(?:bg|text|border|outline|ring|fill|stroke|from|via|to|decoration|accent|caret)-(?:black|white|(?:slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|light|dark)(?:-\d{2,3})?)(?:\/\d+)?$/

/** 禁止绕过 `tokens.css` 的任意方括号 px / rem / 硬编码色魔法值 */
const ARBITRARY_MAGIC_RE =
  /^(?:p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|gap|gap-x|gap-y|text|rounded|shadow|bg|border|outline|ring)-\[[^\]]*(?:px|rem|#|rgb\(|hsl\(|oklch\()[^\]]*\]$/i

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
 *
 * @param uno UnoCSS 生成器实例
 * @param token 待检词元
 * @returns 违规原因描述；合规返回 `null`
 */
async function checkUnoToken(uno: UnoGenerator, token: string): Promise<string | null> {
  const bare = stripVariantPrefixes(token)

  if (token.startsWith('!') || bare.startsWith('!') || bare.endsWith('!')) {
    return '[important] 严禁在 UnoCSS 工具类中使用 `!` important 修饰符，应通过 `@layer` 层序解决覆盖'
  }

  const blocked = uno.getBlocked(token) ?? (bare !== token ? uno.getBlocked(bare) : undefined)
  if (blocked) {
    const meta = blocked[1]
    const msg =
      typeof meta?.message === 'function'
        ? meta.message(token)
        : (meta?.message ?? '命中 uno.config.ts blocklist')
    return `[blocklist] ${msg}`
  }

  if (ARBITRARY_MAGIC_RE.test(bare)) {
    return '[magic-value] 严禁绕过 tokens.css 编写任意 px/rem/颜色方括号魔法值'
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
  it('全仓 src/**/*.vue <template> 静态 class 与 :class 满足 0 违规门禁', async () => {
    const cwd = process.cwd()
    const files = collectVueFiles(resolve(cwd, 'src'))
    expect(files.length).toBeGreaterThan(0)

    const uno = await createGenerator(unoConfig)
    const violations: string[] = []

    for (const file of files) {
      const rel = relative(cwd, file)
      const source = readFileSync(file, 'utf8')
      for (const token of new Set(extractVueTemplateClasses(source))) {
        const reason = await checkUnoToken(uno, token)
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

    // 同步覆盖动态规则（text-* / duration-* / z-*）生成的 var(--*)
    const uno = await createGenerator(unoConfig)
    const dynamicRuleTokens = [
      'text-caption',
      'text-xs',
      'text-sm',
      'text-md',
      'text-lg',
      'text-xl',
      'text-2xl',
      'text-3xl',
      'duration-1',
      'duration-2',
      'duration-3',
      'z-base',
      'z-card-stamp',
      'z-nav',
      'z-back-to-top',
      'z-dropdown',
      'z-header',
      'z-tooltip',
      'z-popover',
      'z-toast',
      'z-banner',
      'z-modal',
      'z-gate',
    ]
    const { css } = await uno.generate(dynamicRuleTokens, { preflights: false })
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
    const uno = await createGenerator(unoConfig)
    expect(uno.config.extractors.map((e) => e.name)).toEqual(['vue-template-class-only'])

    const { css } = await uno.generate([
      'border',
      'border-t',
      'border-dashed',
      'border-0',
      'paper-card',
      'text-caption',
      'text-xl',
      'text-xl/tight',
      'leading-none',
      'p-fluid-5',
      'w-6',
      'max-h-70',
      'hover-only:hover:text-accent',
      'max-sm:flex-col',
      'dark:text-ink-0',
      'transition-colors',
      'duration-1',
      'font-mono',
      'leading-tight',
      'rounded-2',
      'shadow-1',
      'ease-out',
    ])

    // 1. 原生 Wind4 border 规则与 paper-card shortcut
    expect(css).toMatch(/\.border\{border-width:1px;\}/)
    expect(css).toMatch(/\.border-t\{border-top-width:1px;\}/)
    expect(css).toMatch(/\.border-dashed\{--un-border-style:dashed;border-style:dashed;\}/)
    expect(css).toMatch(/\.border-0\{border-width:0px;\}/)
    expect(css).toMatch(/@layer components\{[\s\S]*\.paper-card\{border-width:1px;/)
    expect(css).toContain('var(--line)')
    expect(css).toContain('var(--paper-1)')
    expect(css).toContain('var(--radius-2)')

    // 2. 字阶无 IACVT line-height；带斜杠走 Wind4 原生行高；leading-none 正常生成
    expect(css).toMatch(/\.text-caption\{font-size:var\(--text-caption\);\}/)
    expect(css).toMatch(/\.text-xl\{font-size:var\(--text-xl\);\}/)
    expect(css).not.toContain('--text-xl-lineHeight')
    expect(css).toContain('--text-xl-fontSize: var(--text-xl)')
    expect(css).toMatch(
      /\.text-xl\\\/tight\{font-size:var\(--text-xl-fontSize\);line-height:var\(--leading-tight\);\}/,
    )
    expect(css).toMatch(/\.leading-none\{[^}]*line-height:var\(--leading-none\)/)

    // 3. S1-fluid 间距、线性尺寸与自定义变体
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

    // 4. 动效过渡与 duration-1 协同
    expect(css).toMatch(/\.transition-colors\{[^}]*transition-duration:var\(--un-duration,/)
    expect(css).toMatch(
      /\.duration-1\{--un-duration:var\(--duration-1\);transition-duration:var\(--duration-1\);\}/,
    )

    // 5. 0 循环自定义属性（如 `--font-mono: var(--font-mono)`）
    expect(css).not.toMatch(CIRCULAR_CSS_VAR_RE)

    // 6. 提取器跳过 <script>、<style>、顶层/内部注释、data-class、focus-blur、SVG d 与 === 比较值，
    //    精准提取换行 class、嵌套 <template #slot>、多行 :class 与 ?vue&type=template 片段
    const syntheticSfc = [
      '<script setup lang="ts">',
      "const decoy = 'p-4 text-accent border-dashed </template>'",
      '</script>',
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
      "        { hidden: !open, 'max-sm:flex-col': narrow, 'text-accent': mode === 'grid' },",
      '        `flex ${extra}`,',
      '      ]"',
      '    />',
      '  </template>',
      '</template>',
      '<style scoped>.foo { content: "mt-4"; }</style>',
    ].join('\n')

    const extracted = await uno.generate(syntheticSfc, { id: 'Synthetic.vue', preflights: false })
    expect(extracted.matched).toContain('border')
    expect(extracted.matched).toContain('border-line')
    expect(extracted.matched).toContain('gap-2')
    expect(extracted.matched).toContain('gap-3')
    expect(extracted.matched).toContain('ml-1')
    expect(extracted.matched).toContain('hidden')
    expect(extracted.matched).toContain('max-sm:flex-col')
    expect(extracted.matched).toContain('text-accent')
    expect(extracted.matched).toContain('flex')
    expect(extracted.matched).not.toContain('focus-blur')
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
      { id: 'Synthetic.vue?vue&type=script&setup=true&lang.ts', preflights: false },
    )
    expect([...scriptSub.matched]).toEqual([])

    const styleSub = await uno.generate('.a { content: "class=\\"bg-danger\\""; }', {
      id: 'Synthetic.vue?vue&type=style&index=0&scoped=abc&lang.css',
      preflights: false,
    })
    expect([...styleSub.matched]).toEqual([])

    const templateSub = await uno.generate('<div class="px-2 mt-1" :class="[\'flex\']" />', {
      id: 'Synthetic.vue?vue&type=template&lang.js',
      preflights: false,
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
      },
    )
    expect(vaporRes.matched).toContain('flex')
    const unoProperties = [...css.matchAll(/@property\s+(--[a-z0-9-]+)/g)].map((m) => m[1])
    expect(unoProperties.length).toBeGreaterThan(0)
    expect(unoProperties.every((name) => name?.startsWith('--un-'))).toBe(true)
  })

  it('反向用例精准拦截违规词元，正向用例零误报放行', async () => {
    const uno = await createGenerator(unoConfig)

    const shouldBlock = [
      'bg-gray-500',
      'bg-[#fff]',
      'p-6',
      '-m-6',
      'p-5.5',
      '!p-2',
      'p-2!',
      'hover:!p-2',
      'max-sm:p-6',
      'rounded-lg',
      'backdrop-blur-md',
      'bg-linear-to-r',
      'bg-radial',
      'bg-conic',
      'p-[13px]',
    ]
    const blockedResults = await Promise.all(
      shouldBlock.map(async (token) => ({ token, reason: await checkUnoToken(uno, token) })),
    )
    expect(blockedResults.filter((item) => item.reason === null)).toEqual([])

    const shouldAllow = ['w-6', 'max-h-70', 'p-fluid-5', 'bg-paper-1', 'btn']
    const allowedResults = await Promise.all(
      shouldAllow.map(async (token) => ({ token, reason: await checkUnoToken(uno, token) })),
    )
    expect(allowedResults.filter((item) => item.reason !== null)).toEqual([])
  })
})
