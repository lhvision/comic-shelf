/**
 * @file e2e/tests/fixture.ts
 * @description 统一基于 Vitest 5（`vite-plus/test`）与 Playwright 库（`playwright/test`）的 E2E Fixture。
 *
 * - `browser`：Worker 级常驻 Chromium 实例，支持 `E2E_HEADED=1` 有头调试与 `E2E_CDP_URL` 直连已有浏览器；
 * - `context` / `page`：用例级隔离浏览器上下文（默认 1440×900 视口，信任本地自签名开发证书）；
 * - `gotoRoute`：基于 `E2E_BASE_URL`（默认 `https://localhost:5173`）拼接相对路径并导航至目标路由。
 */
import { test as base } from 'vite-plus/test'
import { chromium, expect } from 'playwright/test'
import type { Browser, BrowserContext, Page } from 'playwright/test'

const DEFAULT_BASE_URL = 'https://localhost:5173'
const DEFAULT_VIEWPORT = { width: 1440, height: 900 } as const

/** 扩展自 Vitest `test` 的 E2E 测试入口，向用例注入 `browser` / `context` / `page` / `gotoRoute`。 */
export const test = base
  // oxlint-disable-next-line no-empty-pattern -- Vitest fixture 依赖解析器要求首参必须为对象解构
  .extend('browser', { scope: 'worker' }, async ({}, { onCleanup }): Promise<Browser> => {
    const cdpUrl = process.env.E2E_CDP_URL?.trim()
    const browser = cdpUrl
      ? await chromium.connectOverCDP(cdpUrl)
      : await chromium.launch({ headless: process.env.E2E_HEADED !== '1' })
    onCleanup(() => browser.close())
    return browser
  })
  .extend('context', async ({ browser }, { onCleanup }): Promise<BrowserContext> => {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: DEFAULT_VIEWPORT,
    })
    onCleanup(() => context.close())
    return context
  })
  .extend('page', async ({ context }, { onCleanup }): Promise<Page> => {
    const page = await context.newPage()
    onCleanup(async () => {
      if (!page.isClosed()) await page.close()
    })
    return page
  })
  .extend('gotoRoute', ({ page }) => {
    const baseURL = process.env.E2E_BASE_URL?.trim() || DEFAULT_BASE_URL
    return async (routePath = '/'): Promise<void> => {
      await page.goto(new URL(routePath, baseURL).toString(), { waitUntil: 'load' })
    }
  })

export { expect }
