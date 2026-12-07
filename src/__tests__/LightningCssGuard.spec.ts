import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { relative, resolve } from 'node:path'
import { describe, it, expect } from 'vite-plus/test'

interface LightningCssWarning {
  message: string
  loc?: {
    filename?: string
    line: number
    column: number
  }
}

interface LightningCssModule {
  transform: (options: {
    filename: string
    code: Uint8Array
    minify?: boolean
    errorRecovery?: boolean
    targets?: Record<string, number>
  }) => {
    code: Uint8Array
    warnings: LightningCssWarning[]
  }
}

interface VueCompilerSfcModule {
  parse: (
    source: string,
    options?: { filename?: string },
  ) => {
    descriptor: {
      styles: Array<{ content: string; scoped?: boolean }>
    }
    errors: unknown[]
  }
  compileStyle: (options: { source: string; filename: string; id: string; scoped?: boolean }) => {
    code: string
    errors: unknown[]
  }
}

const rootRequire = createRequire(import.meta.url)
const viteRequire = createRequire(rootRequire.resolve('vite/package.json'))
const vueRequire = createRequire(rootRequire.resolve('vue/package.json'))
const lightningcss = viteRequire('lightningcss') as LightningCssModule
const compilerSfc = vueRequire('@vue/compiler-sfc') as VueCompilerSfcModule

/** 与 vite.config.ts build.target (chrome139 / edge139 / safari27.3 / ios27.3) 对齐 */
const LIGHTNINGCSS_TARGETS: Record<string, number> = {
  chrome: 139 << 16,
  edge: 139 << 16,
  safari: (27 << 16) | (3 << 8),
  ios_saf: (27 << 16) | (3 << 8),
}

function collectFiles(dir: string, suffix: string): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath, suffix))
    } else if (entry.isFile() && entry.name.endsWith(suffix)) {
      results.push(fullPath)
    }
  }
  return results.sort()
}

/**
 * 仅放行 lightningcss@1.33.0 已知上游解析缺口对应的非致命告警：
 * - `@container anchored(...)`（#1176：`Unexpected token Function("anchored")`）
 * - `@function`（`Unknown at rule: @function`）
 * - `@position-try`（`Unknown at rule: @position-try`）
 * - `::scroll-marker` / `::scroll-marker-group` / `:target-current` / `::details-content`
 * - `container-type: anchored` / `flex-wrap: balance` / `anchor-center`
 * 其余任何拼写错误、缺分号、非法声明或语法错误均视为意外告警并阻断测试，防止 `errorRecovery: true` 静默吞错。
 */
function isAllowedUpstreamWarning(warning: LightningCssWarning, cssLines: string[]): boolean {
  const msg = warning.message
  if (msg.includes('Function("anchored")')) return true
  if (msg.includes('@function') || msg.includes('@position-try')) return true
  if (/scroll-marker|target-current|details-content/.test(msg)) return true
  const lineNum = warning.loc?.line
  const sourceLine = typeof lineNum === 'number' ? (cssLines[lineNum - 1] ?? '') : ''
  if (
    /(?:::scroll-marker(?:-group)?|:target-current|::details-content)/.test(sourceLine) &&
    /pseudo|selector|unexpected/i.test(msg)
  ) {
    return true
  }
  if (
    /\b(?:container-type:\s*anchored|flex-wrap:\s*balance|(?:justify|align)-self:\s*anchor-center)\b/.test(
      sourceLine,
    ) &&
    /unexpected|invalid|unsupported/i.test(msg)
  ) {
    return true
  }
  return false
}

function transformAndCollectUnexpectedWarnings(
  filename: string,
  css: string,
): { minified: string; unexpectedWarnings: string[] } {
  const result = lightningcss.transform({
    filename,
    code: Buffer.from(css, 'utf8'),
    minify: true,
    errorRecovery: true,
    targets: LIGHTNINGCSS_TARGETS,
  })
  const cssLines = css.split('\n')
  const unexpectedWarnings = result.warnings
    .filter((warning) => !isAllowedUpstreamWarning(warning, cssLines))
    .map((warning) => {
      const line = warning.loc?.line ?? 0
      const col = warning.loc?.column ?? 0
      return `${filename}:${line}:${col} ${warning.message}`
    })
  return {
    minified: Buffer.from(result.code).toString('utf8'),
    unexpectedWarnings,
  }
}

describe('LightningCSS errorRecovery warning guard', () => {
  it('emits zero unexpected LightningCSS warnings across src/styles/*.css and all Vue SFC styles while preserving @container anchored(...)', () => {
    const cwd = process.cwd()
    const cssFiles = collectFiles(resolve(cwd, 'src/styles'), '.css')
    const vueFiles = collectFiles(resolve(cwd, 'src'), '.vue')

    expect(cssFiles.length).toBeGreaterThan(0)
    expect(vueFiles.length).toBeGreaterThan(0)

    const sfcErrors: string[] = []
    const unexpectedWarnings: string[] = []
    let mainCssMinified = ''
    let tooltipCssMinified = ''

    for (const file of cssFiles) {
      const rel = relative(cwd, file)
      const source = readFileSync(file, 'utf8')
      const { minified, unexpectedWarnings: fileWarnings } = transformAndCollectUnexpectedWarnings(
        rel,
        source,
      )
      unexpectedWarnings.push(...fileWarnings)
      if (rel === 'src/styles/main.css') {
        mainCssMinified = minified
      }
    }

    for (const file of vueFiles) {
      const rel = relative(cwd, file)
      const source = readFileSync(file, 'utf8')
      const parsed = compilerSfc.parse(source, { filename: rel })
      for (const err of parsed.errors) {
        sfcErrors.push(`${rel}: ${String(err)}`)
      }
      parsed.descriptor.styles.forEach((styleBlock, idx) => {
        const compiled = compilerSfc.compileStyle({
          source: styleBlock.content,
          filename: rel,
          id: `data-v-guard-${idx}`,
          scoped: Boolean(styleBlock.scoped),
        })
        for (const err of compiled.errors) {
          sfcErrors.push(`${rel}[style#${idx}]: ${String(err)}`)
        }
        const { minified, unexpectedWarnings: blockWarnings } =
          transformAndCollectUnexpectedWarnings(`${rel}#style-${idx}`, compiled.code)
        unexpectedWarnings.push(...blockWarnings)
        if (rel === 'src/components/AppTooltip.vue') {
          tooltipCssMinified += minified
        }
      })
    }

    expect(sfcErrors).toEqual([])
    expect(unexpectedWarnings).toEqual([])
    expect(mainCssMinified).toContain('@container anchored(')
    expect(mainCssMinified).toContain('inset-block-start:')
    expect(tooltipCssMinified).toContain('@container anchored(')
  })

  it('catches real CSS syntax typos that errorRecovery: true would otherwise silently drop', () => {
    const { unexpectedWarnings } = transformAndCollectUnexpectedWarnings(
      'synthetic-broken.css',
      '.broken-card::totally-invalid-pseudo { color: red; } @media (min-width: ???) { .a { color: red; } }',
    )
    expect(unexpectedWarnings.length).toBeGreaterThanOrEqual(2)
  })
})
