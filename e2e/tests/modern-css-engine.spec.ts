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
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100)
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

test('验证 AppPopover 隐式锚点、AppTooltip Toggletip 过渡、.anchored-arrow 逻辑翻转与 .line-clamp 截断', async ({
  gotoRoute,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await gotoRoute('/')
  await expect(page.locator('.site-header')).toBeVisible({ timeout: 15000 })

  // 1. 验证 AppPopover 隐式锚点定位（commandfor 点击唤起 + showPopover({ source }) 编程式唤起）与未翻转小三角
  const storageBtn = page.locator('.storage-badge-btn')
  await expect(storageBtn).toBeVisible()
  const popoverId = await storageBtn.getAttribute('commandfor')
  expect(popoverId).toBeTruthy()
  expect(await storageBtn.getAttribute('command')).toBe('toggle-popover')

  const storagePanel = page.locator(`#${popoverId}`)
  await expect(storagePanel).toBeAttached()

  await storageBtn.click()
  await expect.poll(() => storagePanel.evaluate((el) => el.matches(':popover-open'))).toBe(true)
  await expect
    .poll(() => storagePanel.evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity)))
    .toBeCloseTo(1, 2)

  const commandAnchorState = await page.evaluate((id) => {
    const btn = document.querySelector<HTMLElement>('.storage-badge-btn')!
    const panel = document.getElementById(id)!
    const btnStyle = getComputedStyle(btn)
    const panelStyle = getComputedStyle(panel)
    const arrowStyle = getComputedStyle(panel, '::before')
    const btnRect = btn.getBoundingClientRect()
    const panelRect = panel.getBoundingClientRect()
    return {
      triggerAnchorName: btnStyle.anchorName,
      panelPositionAnchor: panelStyle.positionAnchor,
      belowTrigger: panelRect.top >= btnRect.bottom - 1,
      rightAligned: Math.abs(panelRect.right - btnRect.right) <= 4,
      hasAnchoredContainer: CSS.supports('container-type', 'anchored'),
      arrowTopPx: Number.parseFloat(arrowStyle.top),
      arrowBorderTop: arrowStyle.borderTopWidth,
      arrowBorderLeft: arrowStyle.borderLeftWidth,
      arrowBorderBottom: arrowStyle.borderBottomWidth,
      arrowBorderRight: arrowStyle.borderRightWidth,
    }
  }, popoverId!)

  expect(commandAnchorState.triggerAnchorName).toBe('none')
  expect(['normal', 'auto']).toContain(commandAnchorState.panelPositionAnchor)
  expect(commandAnchorState.belowTrigger).toBe(true)
  expect(commandAnchorState.rightAligned).toBe(true)
  if (commandAnchorState.hasAnchoredContainer) {
    expect(commandAnchorState.arrowTopPx).toBeLessThan(0)
    expect(commandAnchorState.arrowBorderTop).toBe('1px')
    expect(commandAnchorState.arrowBorderLeft).toBe('1px')
    expect(commandAnchorState.arrowBorderBottom).toBe('0px')
    expect(commandAnchorState.arrowBorderRight).toBe('0px')
  }

  // 收起后验证编程式 showPopover({ source }) 同样建立隐式锚点定位
  await page.keyboard.press('Escape')
  await expect.poll(() => storagePanel.evaluate((el) => el.matches(':popover-open'))).toBe(false)

  const sourceAnchorState = await page.evaluate((id) => {
    const btn = document.querySelector<HTMLElement>('.storage-badge-btn')!
    const panel = document.getElementById(id) as HTMLElement & {
      showPopover: (options?: { source?: HTMLElement }) => void
      hidePopover: () => void
    }
    panel.showPopover({ source: btn })
    const btnRect = btn.getBoundingClientRect()
    const panelRect = panel.getBoundingClientRect()
    const isOpen = panel.matches(':popover-open')
    panel.hidePopover()
    return {
      isOpen,
      belowTrigger: panelRect.top >= btnRect.bottom - 1,
      rightAligned: Math.abs(panelRect.right - btnRect.right) <= 4,
    }
  }, popoverId!)

  expect(sourceAnchorState.isOpen).toBe(true)
  expect(sourceAnchorState.belowTrigger).toBe(true)
  expect(sourceAnchorState.rightAligned).toBe(true)

  // 2. 验证 .anchored-arrow 在视口碰撞时的 @container anchored(fallback: flip-block / flip-inline) 逻辑翻转
  const arrowFlipResult = await page.evaluate(async () => {
    const hasAnchoredContainer = CSS.supports('container-type', 'anchored')
    const nextFrame = () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      )
    const measureFlip = async (opts: {
      anchorCss: string
      panelClasses: string
      panelArea: string
      panelFallback: string
      panelHeight: number
    }) => {
      const anchor = document.createElement('button')
      anchor.type = 'button'
      anchor.textContent = 'A'
      anchor.style.cssText = opts.anchorCss
      const panel = document.createElement('div') as HTMLDivElement & {
        showPopover: (options?: { source?: HTMLElement }) => void
        hidePopover: () => void
      }
      panel.className = opts.panelClasses
      panel.setAttribute('popover', 'auto')
      panel.style.cssText = [
        'position:fixed',
        'inset:auto',
        'margin:0',
        'padding:0',
        'border:1px solid var(--line-strong)',
        'width:160px',
        `height:${opts.panelHeight}px`,
        'overflow:visible',
        `position-area:${opts.panelArea}`,
        `position-try-fallbacks:${opts.panelFallback}`,
        'container-type:anchored',
      ].join(';')
      document.body.append(anchor, panel)
      try {
        panel.showPopover({ source: anchor })
        await nextFrame()
        const anchorRect = anchor.getBoundingClientRect()
        const panelRect = panel.getBoundingClientRect()
        const arrow = getComputedStyle(panel, '::before')
        return {
          anchorRect: {
            top: anchorRect.top,
            bottom: anchorRect.bottom,
            left: anchorRect.left,
            right: anchorRect.right,
          },
          panelRect: {
            top: panelRect.top,
            bottom: panelRect.bottom,
            left: panelRect.left,
            right: panelRect.right,
          },
          arrowTopPx: Number.parseFloat(arrow.top),
          arrowBottomPx: Number.parseFloat(arrow.bottom),
          arrowRightPx: Number.parseFloat(arrow.right),
          borderTop: arrow.borderTopWidth,
          borderRight: arrow.borderRightWidth,
          borderBottom: arrow.borderBottomWidth,
          borderLeft: arrow.borderLeftWidth,
        }
      } finally {
        try {
          panel.hidePopover()
        } catch {
          // ignore
        }
        panel.remove()
        anchor.remove()
      }
    }

    const blockProbe = await measureFlip({
      anchorCss: 'position:fixed;left:48px;bottom:8px;width:48px;height:28px;margin:0;',
      panelClasses: 'anchored-arrow has-arrow side-bottom align-start',
      panelArea: 'block-end span-inline-end',
      panelFallback: 'flip-block',
      panelHeight: 120,
    })

    const inlineProbe = await measureFlip({
      anchorCss: 'position:fixed;top:140px;right:8px;width:48px;height:28px;margin:0;',
      panelClasses: 'anchored-arrow has-arrow side-right align-start',
      panelArea: 'inline-end span-block-end',
      panelFallback: 'flip-inline',
      panelHeight: 64,
    })

    return { hasAnchoredContainer, blockProbe, inlineProbe }
  })

  expect(arrowFlipResult.blockProbe.panelRect.bottom).toBeLessThanOrEqual(
    arrowFlipResult.blockProbe.anchorRect.top + 1,
  )
  expect(arrowFlipResult.inlineProbe.panelRect.right).toBeLessThanOrEqual(
    arrowFlipResult.inlineProbe.anchorRect.left + 1,
  )
  if (arrowFlipResult.hasAnchoredContainer) {
    // side-bottom 经 flip-block 翻至锚点上方：小三角切到底边且仅保留 bottom + right 边框
    expect(arrowFlipResult.blockProbe.arrowBottomPx).toBeLessThan(0)
    expect(arrowFlipResult.blockProbe.borderBottom).toBe('1px')
    expect(arrowFlipResult.blockProbe.borderRight).toBe('1px')
    expect(arrowFlipResult.blockProbe.borderTop).toBe('0px')
    expect(arrowFlipResult.blockProbe.borderLeft).toBe('0px')

    // side-right 经 flip-inline 翻至锚点左侧：小三角切到右边且仅保留 top + right 边框
    expect(arrowFlipResult.inlineProbe.arrowRightPx).toBeLessThan(0)
    expect(arrowFlipResult.inlineProbe.borderTop).toBe('1px')
    expect(arrowFlipResult.inlineProbe.borderRight).toBe('1px')
    expect(arrowFlipResult.inlineProbe.borderBottom).toBe('0px')
    expect(arrowFlipResult.inlineProbe.borderLeft).toBe('0px')
  }

  // 3. 验证 AppTooltip Toggletip 预挂载语义与纯 :popover-open + allow-discrete 进退场过渡
  const guestBtn = page.locator('.guest-roster-btn')
  if (await guestBtn.isVisible()) {
    await guestBtn.click()
    const infoBtn = page.locator('.title-info-btn')
    await expect(infoBtn).toBeVisible({ timeout: 10000 })

    const tipId = await infoBtn.getAttribute('popovertarget')
    expect(tipId).toBeTruthy()
    expect(await infoBtn.getAttribute('aria-describedby')).toBeNull()
    expect(await infoBtn.getAttribute('aria-controls')).toBe(tipId)
    expect(await infoBtn.getAttribute('aria-expanded')).toBe('false')

    const tip = page.locator(`#${tipId}`)
    await expect(tip).toBeAttached()
    const tipMeta = await tip.evaluate((el) => {
      const style = getComputedStyle(el)
      return {
        popover: el.getAttribute('popover'),
        transitionProperty: style.transitionProperty,
      }
    })
    expect(tipMeta.popover).toBe('hint')
    expect(tipMeta.transitionProperty).toContain('opacity')
    expect(tipMeta.transitionProperty).toContain('overlay')
    expect(tipMeta.transitionProperty).toContain('display')

    // 先将焦点移出（Modal 首焦可能落在 .title-info-btn）并等气泡完全归位，再验证点击 Toggletip 唤起与收起过渡
    const modalTitleText = page.locator('.guest-modal-title > span').first()
    await modalTitleText.click()
    await expect.poll(() => tip.evaluate((el) => el.matches(':popover-open'))).toBe(false)
    await expect(infoBtn).toHaveAttribute('aria-expanded', 'false')

    await infoBtn.click()
    await expect.poll(() => tip.evaluate((el) => el.matches(':popover-open'))).toBe(true)
    await expect(infoBtn).toHaveAttribute('aria-expanded', 'true')
    await expect
      .poll(() => tip.evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity)))
      .toBeCloseTo(1, 2)

    const tipRightOfTrigger = await page.evaluate((id) => {
      const btn = document.querySelector<HTMLElement>('.title-info-btn')!
      const tipEl = document.getElementById(id)!
      return tipEl.getBoundingClientRect().left >= btn.getBoundingClientRect().right - 1
    }, tipId!)
    expect(tipRightOfTrigger).toBe(true)

    // 点击弹窗标题文案触发收起：退出 :popover-open 但保留 DOM 播放退场过渡，opacity 归零
    await modalTitleText.click()
    await expect.poll(() => tip.evaluate((el) => el.matches(':popover-open'))).toBe(false)
    await expect(infoBtn).toHaveAttribute('aria-expanded', 'false')
    await expect(tip).toBeAttached()
    await expect
      .poll(() => tip.evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity)))
      .toBeCloseTo(0, 2)

    await page.keyboard.press('Escape')
  }

  // 4. 验证 Wind4 .line-clamp-2 与 AppTextClamp（--_clamp-lines: 1/2/3）保持 overflow: hidden 与真实多行截断高度约束
  const hasLineClamp2Rule = () =>
    page.evaluate(() => {
      const probe = document.createElement('p')
      probe.className = 'line-clamp-2'
      document.body.appendChild(probe)
      try {
        return getComputedStyle(probe).getPropertyValue('-webkit-line-clamp').trim() === '2'
      } finally {
        probe.remove()
      }
    })

  // 开发态（vp dev）下 UnoCSS 按 Vite 模块 transform 按需提取，若尚未加载唯一使用 .line-clamp-2 的台词浮层则先触发挂载
  if (!(await hasLineClamp2Rule())) {
    const searchInput = page.locator('.search-field input[role="combobox"]')
    await expect(searchInput).toBeVisible()
    await searchInput.click()
    await searchInput.pressSequentially('/dialogue')
    await searchInput.press('Enter')
    await expect.poll(hasLineClamp2Rule, { timeout: 10000 }).toBe(true)
    await searchInput.press('Backspace')
  }

  const clampMetrics = await page.evaluate(() => {
    const scanAppClampRule = (
      rules: CSSRuleList,
    ): { found: boolean; scopeAttr: string | null } | null => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSStyleRule) {
          if (rule.cssText.includes('--_clamp-lines')) {
            const match = rule.selectorText.match(/\.app-text-clamp\[(data-v-[\w-]+)\]/)
            if (match?.[1]) return { found: true, scopeAttr: match[1] }
            if (/\.app-text-clamp\b/.test(rule.selectorText)) {
              return { found: true, scopeAttr: null }
            }
          }
        } else if ('cssRules' in rule) {
          const nested = scanAppClampRule((rule as CSSGroupingRule).cssRules)
          if (nested) return nested
        }
      }
      return null
    }

    let appClampRule: { found: boolean; scopeAttr: string | null } | null = null
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        appClampRule = scanAppClampRule(sheet.cssRules)
        if (appClampRule) break
      } catch {
        // 忽略跨域样式表 SecurityError
      }
    }

    const host = document.createElement('div')
    host.style.cssText =
      'position:fixed;left:0;top:0;width:140px;font-size:14px;line-height:20px;visibility:hidden;'
    const sample =
      '纸间藏书多行文本截断实测样本：用于验证单行、双行与三行截断在真实 Chromium 布局引擎下的高度裁切与溢出打点表现。'
    const makeNode = (cls?: string, scopeAttr?: string | null, lines?: number) => {
      const el = document.createElement('p')
      if (cls) el.className = cls
      if (scopeAttr) el.setAttribute(scopeAttr, '')
      if (typeof lines === 'number') el.style.setProperty('--_clamp-lines', String(lines))
      el.style.margin = '0'
      el.textContent = sample
      return el
    }

    const windClamp2 = makeNode('line-clamp-2')
    const c1 = makeNode('app-text-clamp', appClampRule?.scopeAttr, 1)
    const c2 = makeNode('app-text-clamp', appClampRule?.scopeAttr, 2)
    const c3 = makeNode('app-text-clamp', appClampRule?.scopeAttr, 3)
    const full = makeNode()
    host.append(windClamp2, c1, c2, c3, full)
    document.body.appendChild(host)
    try {
      const read = (el: HTMLElement) => {
        const s = getComputedStyle(el)
        return {
          display: s.display,
          overflow: s.overflow,
          webkitLineClamp: s.getPropertyValue('-webkit-line-clamp').trim(),
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
        }
      }
      return {
        appClampRuleFound: Boolean(appClampRule?.found),
        windClamp2: read(windClamp2),
        c1: read(c1),
        c2: read(c2),
        c3: read(c3),
        fullHeight: full.clientHeight,
      }
    } finally {
      host.remove()
    }
  })

  expect(clampMetrics.appClampRuleFound).toBe(true)
  expect(['-webkit-box', 'flow-root']).toContain(clampMetrics.windClamp2.display)
  expect(clampMetrics.windClamp2.overflow).toBe('hidden')
  expect(clampMetrics.windClamp2.webkitLineClamp).toBe('2')
  expect(clampMetrics.windClamp2.clientHeight).toBe(40)
  expect(clampMetrics.windClamp2.scrollHeight).toBeGreaterThan(
    clampMetrics.windClamp2.clientHeight + 1,
  )
  expect(clampMetrics.windClamp2.clientHeight).toBeLessThan(clampMetrics.fullHeight)

  for (const [idx, metric] of [clampMetrics.c1, clampMetrics.c2, clampMetrics.c3].entries()) {
    const expectedLines = idx + 1
    expect(['-webkit-box', 'flow-root']).toContain(metric.display)
    expect(metric.overflow).toBe('hidden')
    expect(metric.webkitLineClamp).toBe(String(expectedLines))
    expect(metric.clientHeight).toBe(expectedLines * 20)
    expect(metric.scrollHeight).toBeGreaterThan(metric.clientHeight + 1)
  }
  expect(clampMetrics.c1.clientHeight).toBeLessThan(clampMetrics.c2.clientHeight)
  expect(clampMetrics.c2.clientHeight).toBeLessThan(clampMetrics.c3.clientHeight)
  expect(clampMetrics.c3.clientHeight).toBeLessThan(clampMetrics.fullHeight)
})
