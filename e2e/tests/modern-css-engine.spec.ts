import { test, expect } from './fixture'

test('验证现代 CSS @function / if() / progress() 在双引擎浏览器中的真实渲染与响应', async ({
  gotoRoute,
  page,
}) => {
  await gotoRoute('/')
  await expect(page.locator('.site-header')).toBeVisible({ timeout: 15000 })

  // 1. 验证宿主 Chromium 内核原生支持 CSS if()、@function 与 progress()
  const support = await page.evaluate(() => ({
    hasIf: CSS.supports('color', 'if(media(width > 0px): red; else: blue)'),
    hasCustomFn: CSS.supports('color', '--mix(red, 50%)'),
    hasCssFunctionRule:
      typeof (globalThis as { CSSFunctionRule?: unknown }).CSSFunctionRule === 'function',
    hasProgress: CSS.supports('transform', 'scaleX(progress(1, 0, 10))'),
    targetSize: getComputedStyle(document.documentElement).getPropertyValue('--target-size').trim(),
    accentSoft: getComputedStyle(document.documentElement).getPropertyValue('--accent-soft').trim(),
    line: getComputedStyle(document.documentElement).getPropertyValue('--line').trim(),
    shadow1: getComputedStyle(document.documentElement).getPropertyValue('--shadow-1').trim(),
    headerBg: getComputedStyle(document.querySelector('.site-header')!).backgroundColor,
  }))

  expect(support.hasIf).toBe(true)
  expect(support.hasCustomFn).toBe(true)
  expect(support.hasCssFunctionRule).toBe(true)
  expect(support.hasProgress).toBe(true)
  expect(support.targetSize).toBe('24px')
  expect(support.accentSoft).not.toBe('')
  expect(support.line).not.toBe('')
  expect(support.shadow1).not.toBe('')
  expect(support.headerBg).not.toBe('rgba(0, 0, 0, 0)')

  // 2. 验证 AmbientWatermark 与 tokens.css 在亮/暗模式下的 if(media(prefers-color-scheme: dark)) 响应
  const watermark = page.locator('.ambient-watermark.is-page')
  if (await watermark.count()) {
    await page.emulateMedia({ colorScheme: 'light' })
    await expect
      .poll(() => watermark.evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity)))
      .toBeCloseTo(0.038, 3)
    const lightWm = await watermark.evaluate((el) => ({
      mixBlendMode: getComputedStyle(el).mixBlendMode,
      accentSoft: getComputedStyle(document.documentElement)
        .getPropertyValue('--accent-soft')
        .trim(),
    }))
    expect(lightWm.mixBlendMode).toBe('multiply')

    await page.emulateMedia({ colorScheme: 'dark' })
    await expect
      .poll(() => watermark.evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity)))
      .toBeCloseTo(0.055, 3)
    const darkWm = await watermark.evaluate((el) => ({
      mixBlendMode: getComputedStyle(el).mixBlendMode,
      accentSoft: getComputedStyle(document.documentElement)
        .getPropertyValue('--accent-soft')
        .trim(),
    }))
    expect(darkWm.mixBlendMode).toBe('screen')
    expect(darkWm.accentSoft).not.toBe(lightWm.accentSoft)

    await page.emulateMedia({ colorScheme: 'light' })
  }

  // 3. 验证视口断点下 .grid-2 与 BackToTop 的 if(media(width <= 680px)) 响应式计算
  await page.setViewportSize({ width: 1280, height: 900 })
  const desktopCols = await page.evaluate(() => {
    const probe = document.createElement('div')
    probe.className = 'grid-2'
    probe.style.width = '600px'
    probe.innerHTML = '<div>a</div><div>b</div>'
    document.body.appendChild(probe)
    const cols = getComputedStyle(probe).gridTemplateColumns.trim().split(/\s+/).length
    probe.remove()
    return cols
  })
  expect(desktopCols).toBe(2)

  await page.setViewportSize({ width: 390, height: 844 })
  const mobileCols = await page.evaluate(() => {
    const probe = document.createElement('div')
    probe.className = 'grid-2'
    probe.style.width = '320px'
    probe.innerHTML = '<div>a</div><div>b</div>'
    document.body.appendChild(probe)
    const cols = getComputedStyle(probe).gridTemplateColumns.trim().split(/\s+/).length
    probe.remove()
    return cols
  })
  expect(mobileCols).toBe(1)

  // 验证 BackToTop 在 >= 681px 与 <= 680px 下通过 if(media(width <= 680px)) 动态切换定位边距
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.evaluate(() => window.scrollTo(0, 800))
  await page.waitForTimeout(200)
  const backToTop = page.locator('.back-to-top')
  if (await backToTop.count()) {
    const desktopBottom = await backToTop.evaluate((el) =>
      Number.parseFloat(getComputedStyle(el).bottom),
    )
    await page.setViewportSize({ width: 390, height: 844 })
    const mobileBottom = await backToTop.evaluate((el) =>
      Number.parseFloat(getComputedStyle(el).bottom),
    )
    expect(desktopBottom).toBeGreaterThan(mobileBottom)
  }
  await page.evaluate(() => window.scrollTo(0, 0))

  // 4. 恢复桌面视口并打开 StoragePopover 验证 AppProgressBar 的原生 progress() 与 reduced-motion if()
  await page.setViewportSize({ width: 1280, height: 900 })
  const storageBtn = page.locator('.storage-badge-btn')
  await expect(storageBtn).toBeVisible()
  await storageBtn.click()

  const progressBar = page.locator('.storage-gauge .app-progress-bar').first()
  await expect(progressBar).toBeVisible()
  const progressFill = progressBar.locator('.app-progress-bar__fill')
  await expect(progressFill).toBeAttached()

  // 先核验组件真实 props 绑定的 --value / --max 与 progress() 渲染结果一致（poll 避开过渡中间帧）
  await expect
    .poll(() =>
      progressBar.evaluate((el) => {
        const style = getComputedStyle(el)
        const value = Number.parseFloat(style.getPropertyValue('--value'))
        const max = Number.parseFloat(style.getPropertyValue('--max'))
        const expected = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0
        const fill = el.querySelector('.app-progress-bar__fill')!
        const matrix = new DOMMatrixReadOnly(getComputedStyle(fill).transform)
        return Math.abs(matrix.a - expected)
      }),
    )
    .toBeLessThan(0.001)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  const progressComputed = await progressBar.evaluate((el) => {
    el.style.setProperty('--value', '50')
    el.style.setProperty('--max', '100')
    const fill = el.querySelector('.app-progress-bar__fill')!
    const s = getComputedStyle(fill)
    return {
      transform: s.transform,
      transitionProperty: s.transitionProperty,
    }
  })
  expect(progressComputed.transform).toBe('matrix(0.5, 0, 0, 1, 0, 0)')
  expect(progressComputed.transitionProperty).toBe('none')

  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.keyboard.press('Escape')
})
