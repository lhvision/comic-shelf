import { test, expect, liveLibraryEnabled } from './fixture'
import type { Page } from 'playwright/test'

const SOURCE = 'jm'
const SOURCE_ID = '1211472'

interface ProgressSnapshot {
  last_page: number
  total_pages: number
}

async function readProgressSnapshot(
  page: Page,
  source: string,
  sourceId: string,
): Promise<ProgressSnapshot> {
  return page.evaluate(
    async ({ source, sourceId }) => {
      const response = await fetch(`/api/library/${source}/${sourceId}/progress`)
      if (!response.ok) throw new Error(`读取阅读进度失败: ${response.status}`)
      const data = (await response.json()) as ProgressSnapshot
      return { last_page: data.last_page, total_pages: data.total_pages }
    },
    { source, sourceId },
  )
}

async function restoreProgressSnapshot(
  page: Page,
  source: string,
  sourceId: string,
  snapshot: ProgressSnapshot,
): Promise<void> {
  if (snapshot.last_page <= 0) return
  await page.evaluate(
    async ({ source, sourceId, snapshot }) => {
      const response = await fetch(`/api/library/${source}/${sourceId}/progress`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          page: snapshot.last_page,
          total_pages: snapshot.total_pages,
        }),
      })
      if (!response.ok) throw new Error(`还原阅读进度失败: ${response.status}`)
    },
    { source, sourceId, snapshot },
  )
}

test.describe.skipIf(!liveLibraryEnabled)('JM1211472 全流程与近期架构改动 E2E 回归测试', () => {
  test('1. 书架卡片呈现、红心收藏切换与响应式状态回归', async ({ gotoRoute, page }) => {
    // 1. 访问首页书架
    await gotoRoute('/')
    await expect(page.locator('.site-header')).toBeVisible()

    // 2. 通过书架检索定位 JM1211472 卡片（默认分页排序下该条目位于后续分页）
    await page.locator('.search-field input[type="search"]').fill('JM1211472')
    const card = page.locator('.comic-card').filter({
      has: page.locator('.id-stamp', { hasText: 'JM1211472' }),
    })
    await expect(card).toBeVisible({ timeout: 10000 })

    // 验证标题与页数信息正确
    await expect(card.locator('.card-meta')).toContainText('42P')

    // 3. 验证红心收藏按钮交互与乐观更新
    const favBtn = card.locator('.favorite-button')
    await expect(favBtn).toBeVisible()

    const initialPressed = (await favBtn.getAttribute('aria-pressed')) === 'true'
    const initialPressedAttr = String(initialPressed)
    try {
      await favBtn.click()
      await expect(favBtn).toHaveAttribute('aria-pressed', String(!initialPressed))
    } finally {
      // 失败时也恢复初始收藏状态，保持开发书库整洁
      if ((await favBtn.getAttribute('aria-pressed')) !== initialPressedAttr) {
        await favBtn.click()
        await expect(favBtn).toHaveAttribute('aria-pressed', initialPressedAttr)
      }
    }
  })

  test('2. 详情页直达、useChapterCache 缓存状态与元数据回归', async ({ gotoRoute, page }) => {
    // 1. 直达 JM1211472 详情页
    await gotoRoute('/comic/jm/1211472')

    // 2. 验证 Hero 头部与元数据就绪
    const hero = page.locator('.detail-hero')
    await expect(hero).toBeVisible({ timeout: 10000 })

    // 3. 验证操作栏（DetailActionBar）
    const readBtn = page.locator('.btn-read')
    await expect(readBtn).toBeVisible()

    // 验证由 useChapterCache 驱动的存档状态（42P 全部已存档）
    const actionButtons = page.locator('.detail-actions button')
    await expect(actionButtons.filter({ hasText: '已全部存档' })).toBeVisible()

    // 4. 验证画页索引网格与 PageTile 就地呈现
    const pageTiles = page.locator('.page-tile')
    await expect(pageTiles.first()).toBeVisible()
    await expect(pageTiles.first().locator('.page-state')).toHaveText('已存档')
  })

  test('3. 阅读器沉浸阅读、翻页与阅读进度跨页联动回归', async ({ gotoRoute, page }) => {
    // 1. 先直达详情页确保页面已加载应用同源上下文，再读取服务端进度快照
    await gotoRoute('/comic/jm/1211472')
    const snapshot = await readProgressSnapshot(page, SOURCE, SOURCE_ID)
    const totalPages = snapshot.total_pages || 42
    try {
      const readBtn = page.locator('.btn-read')
      await expect(readBtn).toBeVisible({ timeout: 10000 })

      await readBtn.click()
      await page.waitForURL(/\/read\//)
      const readerUrl = new URL(page.url())
      const initialReaderPage = Number(readerUrl.pathname.split('/').pop()) || 1

      // 2. 验证阅读器主视图加载
      const readerView = page.locator('.reader-view')
      await expect(readerView).toBeVisible({ timeout: 10000 })

      // 等待画页图片就绪
      const pageImage = page.locator('.comic-page-image').first()
      await expect(pageImage).toBeVisible({ timeout: 15000 })

      // 3. 执行键盘翻页操作，以 Web-First 等待防抖后的阅读进度 PUT 落库
      const moveKey = initialReaderPage >= totalPages ? 'ArrowUp' : 'ArrowDown'
      const progressSaved = page.waitForResponse(
        async (response) => {
          if (
            response.request().method() !== 'PUT' ||
            !response.url().includes(`/api/library/${SOURCE}/${SOURCE_ID}/progress`) ||
            !response.ok()
          ) {
            return false
          }
          const data = (await response.json().catch(() => null)) as ProgressSnapshot | null
          return (
            typeof data?.last_page === 'number' &&
            data.last_page > 0 &&
            data.last_page !== snapshot.last_page
          )
        },
        { timeout: 10000 },
      )
      await page.keyboard.press(moveKey)
      const savedBody = (await (await progressSaved).json()) as ProgressSnapshot
      const savedPage = savedBody.last_page

      // 4. 按 Escape 返回详情页
      await page.keyboard.press('Escape')
      await page.waitForURL(/\/comic\/jm\/1211472$/)

      // 5. 回到首页书架，验证进度徽印
      await gotoRoute('/')
      await page.locator('.search-field input[type="search"]').fill('JM1211472')
      const card = page.locator('.comic-card').filter({
        has: page.locator('.id-stamp', { hasText: 'JM1211472' }),
      })
      await expect(card).toBeVisible({ timeout: 10000 })

      // 验证卡片上的阅读进度印章呈现
      const stamp = card.locator('.reading-stamp')
      await expect(stamp).toBeVisible({ timeout: 10000 })
      if (savedPage >= totalPages) {
        await expect(stamp).toContainText('已读')
      } else {
        await expect(stamp).toContainText(`${savedPage}P`)
      }
    } finally {
      await restoreProgressSnapshot(page, SOURCE, SOURCE_ID, snapshot)
    }
  })
})
