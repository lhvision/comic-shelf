/**
 * @file e2e/tests/fixture.ts
 * @description 统一基于 Vitest 5（`vite-plus/test`）与 Playwright 库（`playwright/test`）的 E2E Fixture。
 *
 * - `browser`：Worker 级常驻 Chromium 实例，支持 `E2E_HEADED=1` 有头调试与 `E2E_CDP_URL` 直连已有浏览器；
 * - `context` / `page`：用例级隔离浏览器上下文（默认 1440×900 视口，信任本地自签名开发证书）；
 * - `gotoRoute`：基于 `E2E_BASE_URL`（默认 `https://localhost:5173`）拼接相对路径并导航至目标路由；
 * - `liveLibraryEnabled`：是否允许运行依赖本地开发书库真实作品/索引的用例（`E2E_LIVE_LIBRARY=1`）。
 */
import { test as base } from 'vite-plus/test'
import { chromium, expect } from 'playwright/test'
import type { Browser, BrowserContext, Page } from 'playwright/test'

const DEFAULT_BASE_URL = 'https://localhost:5173'
const DEFAULT_VIEWPORT = { width: 1440, height: 900 } as const

/** 依赖开发书库真实数据的用例统一开关；默认关闭，避免依赖或污染本地书库。 */
export const liveLibraryEnabled = process.env.E2E_LIVE_LIBRARY === '1'

/**
 * 拦截阅读进度 PUT 写入并返回成功响应，用于不验证服务端进度落库的阅读器用例，
 * 避免 E2E 阅读行为污染开发书库中的用户阅读进度。
 */
export async function blockReadingProgressWrites(page: Page): Promise<void> {
  await page.route('**/api/library/*/*/progress', async (route) => {
    const request = route.request()
    if (request.method() !== 'PUT') {
      await route.continue()
      return
    }
    const payload = request.postDataJSON() as { page?: number; total_pages?: number } | null
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        last_page: Number(payload?.page) || 0,
        total_pages: Number(payload?.total_pages) || 0,
        updated_at: Math.floor(Date.now() / 1000),
      }),
    })
  })
}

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
