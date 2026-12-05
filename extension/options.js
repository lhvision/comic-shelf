/**
 * 纸间 · Paper Room 扩展配置面板逻辑
 * 遵循 Impeccable 设计规范、可用性标准与草稿暂存单一提交模型
 */
import {
  BUILTIN_PROVIDERS,
  createEmptyCustomDomainsMap,
  sanitizeDomain,
  isValidDomain,
  guessProviderFromDomain,
  findDomainOwner,
  migrateCustomDomains,
  getOptionalOriginPattern,
} from './constants.js'

const SVG_NS = 'http://www.w3.org/2000/svg'

/**
 * 构建纯矢量装饰性 SVG 图标（零 innerHTML，兼容 Trusted Types）
 * @param {Array<[string, Record<string, string | number>]>} elements
 * @param {{ className?: string, size?: number }} [options]
 * @returns {SVGSVGElement}
 */
function createSvgIcon(elements, { className = 'icon-svg', size } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  if (size) {
    svg.style.width = `${size}px`
    svg.style.height = `${size}px`
  }
  for (const [tag, attrs] of elements) {
    const node = document.createElementNS(SVG_NS, tag)
    for (const [key, value] of Object.entries(attrs)) {
      node.setAttribute(key, String(value))
    }
    svg.appendChild(node)
  }
  return svg
}

const INVALID_URL_MSG = '请输入合法的 URL 地址 (如 http://localhost:8000)'
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i
const SCHEMELESS_HOST_PORT_RE = /^(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+):\d+(?:[/?#]|$)/i
const LEADING_SLASH_RE = /^[/\\]/
const HTTP_PREFIX_RE = /^https?:/i
const HTTP_ORIGIN_RE = /^https?:\/\/[^/\\]/i

/**
 * 校验并规范化纸间服务 URL（RFC 规范防御性校验）：
 * - 先大小写不敏感检测已有协议头（区分 hostname:port 与显式 scheme），杜绝 HTTPS:// 降级或 ftp/file/javascript 穿透；
 * - 拒绝前导斜杠/反斜杠及 `http://\` 等畸形起源，杜绝 WHATWG URL 解析器归一化为主机名；
 * - 拒绝凭据段（user:pass@）及查询参数/锚点（?/#），确保后续 API 路径拼接安全。
 * @param {string} raw
 * @returns {{ ok: true, url: string } | { ok: false, msg: string }}
 */
export function validateServerUrl(raw) {
  const input = typeof raw === 'string' ? raw.trim() : ''
  if (!input) return { ok: false, msg: '服务地址不能为空' }

  if (LEADING_SLASH_RE.test(input) || (HTTP_PREFIX_RE.test(input) && !HTTP_ORIGIN_RE.test(input))) {
    return { ok: false, msg: INVALID_URL_MSG }
  }

  const normalized =
    !SCHEME_RE.test(input) || SCHEMELESS_HOST_PORT_RE.test(input) ? `http://${input}` : input
  const parsed = URL.parse(normalized)
  if (!parsed) return { ok: false, msg: INVALID_URL_MSG }

  const checks = [
    [
      parsed.protocol !== 'http:' && parsed.protocol !== 'https:',
      '服务地址必须使用 http:// 或 https:// 协议',
    ],
    [!parsed.hostname, '服务地址缺少有效主机名'],
    [Boolean(parsed.username || parsed.password), '服务地址不能包含用户名或密码凭据'],
    [
      Boolean(parsed.search || parsed.hash || normalized.includes('?') || normalized.includes('#')),
      '服务地址不能包含查询参数或锚点',
    ],
  ]
  const failed = checks.find(([invalid]) => invalid)
  if (failed) return { ok: false, msg: failed[1] }

  return { ok: true, url: parsed.href.replace(/\/+$/, '') }
}

/**
 * 根据域名冲突归属信息生成面向用户的冲突说明文案
 * @param {string} domain
 * @param {{ conflictType: string, isBuiltin?: boolean, source: string, name: string, conflictDomain?: string }} owner
 * @param {string} targetSource
 * @returns {string | null}
 */
function formatDomainCollision(domain, owner, targetSource) {
  const sameSource = owner.source === targetSource
  switch (owner.conflictType) {
    case 'exact':
      if (owner.isBuiltin) return `${domain}（已在【${owner.name}】官方内置中）`
      return sameSource
        ? `${domain}（已在【${owner.name}】自定义分流中）`
        : `${domain}（已属于【${owner.name}】自定义分流，不可跨图源重复配置）`
    case 'subdomain':
      return sameSource
        ? `${domain}（已属于【${owner.name}】域名 ${owner.conflictDomain} 的子域名，无需重复添加）`
        : `${domain}（属于【${owner.name}】域名 ${owner.conflictDomain} 的子域名，不可跨图源冲突添加）`
    case 'parent':
      return `${domain}（包含了【${owner.name}】已有分流 ${owner.conflictDomain}，不可跨层级重叠添加）`
    default:
      return null
  }
}

/**
 * 在用户手势同步阶段直接向浏览器请求非本机服务源的可选主机权限
 * （遵循 MV3 Rule #20：严禁在其前执行任何 await；已授权源会直接静默解析为 true）
 * @param {string} serverUrl
 * @returns {Promise<{ granted: boolean, originPattern: string | null, error?: string }>}
 */
async function requestServerOriginPermission(serverUrl) {
  const originPattern = getOptionalOriginPattern(serverUrl)
  if (!originPattern || typeof chrome === 'undefined' || !chrome?.permissions?.request) {
    return { granted: true, originPattern }
  }
  try {
    const granted = await chrome.permissions.request({ origins: [originPattern] })
    return { granted: Boolean(granted), originPattern }
  } catch (err) {
    return {
      granted: false,
      originPattern,
      error: err?.message || '权限申请被浏览器拒绝',
    }
  }
}

/**
 * 初始化扩展选项页交互与本地配置加载
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function initOptionsPage({ signal } = {}) {
  const serverUrlInput = document.getElementById('serverUrl')
  const serverUrlError = document.getElementById('serverUrlError')
  const tokenInput = document.getElementById('token')
  const enableNotificationsInput = document.getElementById('enableNotifications')
  const providerSelect = document.getElementById('providerSelect')
  const domainInput = document.getElementById('domainInput')
  const addDomainBtn = document.getElementById('addDomainBtn')
  const domainFeedback = document.getElementById('domainFeedback')
  const domainSuggestHint = document.getElementById('domainSuggestHint')
  const providerCardsContainer = document.getElementById('providerCardsContainer')
  const testBtn = document.getElementById('testBtn')
  const testBtnIcon = document.getElementById('testBtnIcon')
  const testBtnSpinner = document.getElementById('testBtnSpinner')
  const testBtnText = document.getElementById('testBtnText')
  const resetBtn = document.getElementById('resetBtn')
  const saveBtn = document.getElementById('saveBtn')
  const saveBtnText = document.getElementById('saveBtnText')
  const dirtyIndicator = document.getElementById('dirtyIndicator')
  const statusBox = document.getElementById('statusBox')
  const statusIcons = statusBox ? Array.from(statusBox.querySelectorAll('[data-status-icon]')) : []
  const statusText = document.getElementById('statusText')

  if (!serverUrlInput) return

  /**
   * 深拷贝图源自定义分流字典
   */
  function cloneCustomDomains(map) {
    const res = createEmptyCustomDomainsMap()
    if (map && typeof map === 'object') {
      for (const p of BUILTIN_PROVIDERS) {
        if (Array.isArray(map[p.source])) {
          res[p.source] = [...map[p.source]]
        }
      }
    }
    return res
  }

  // 本地草稿与已持久化快照
  let customDomainsDraft = createEmptyCustomDomainsMap()
  let savedSnapshot = {
    serverUrl: 'http://localhost:8000',
    token: '',
    enableNotifications: true,
    customDomains: createEmptyCustomDomainsMap(),
  }

  // 1. 脏状态与离开防护检测（仅在存在未保存修改时动态挂载 beforeunload，保持 bfcache 友好）
  let beforeUnloadAttached = false
  function handleBeforeUnload(e) {
    e.preventDefault()
    e.returnValue = ''
  }

  function detachBeforeUnload() {
    if (beforeUnloadAttached) {
      window.removeEventListener('beforeunload', handleBeforeUnload)
      beforeUnloadAttached = false
    }
  }

  function isDirty() {
    const currentUrl = (serverUrlInput.value || '').trim()
    const currentToken = tokenInput.value.trim()
    const urlDirty = currentUrl !== savedSnapshot.serverUrl
    const tokenDirty = currentToken !== savedSnapshot.token
    const notifDirty = enableNotificationsInput.checked !== savedSnapshot.enableNotifications

    const sources = BUILTIN_PROVIDERS.map((p) => p.source)
    const domainsDirty = sources.some((src) => {
      const draftList = customDomainsDraft[src] || []
      const savedList = savedSnapshot.customDomains[src] || []
      if (draftList.length !== savedList.length) return true
      return draftList.some((d, idx) => d !== savedList[idx])
    })

    return urlDirty || tokenDirty || notifDirty || domainsDirty
  }

  function updateDirtyState() {
    const dirty = isDirty()
    dirtyIndicator.hidden = !dirty
    resetBtn.hidden = !dirty
    saveBtnText.textContent = dirty ? '保存修改' : '保存配置'
    if (dirty && !beforeUnloadAttached) {
      window.addEventListener('beforeunload', handleBeforeUnload)
      beforeUnloadAttached = true
    } else if (!dirty) {
      detachBeforeUnload()
    }
  }

  // 2. 服务 URL 错误提示状态控制
  function clearServerUrlError() {
    serverUrlInput.removeAttribute('aria-invalid')
    serverUrlError.textContent = ''
    serverUrlError.className = 'field-error-msg'
  }

  function setServerUrlError(msg) {
    serverUrlInput.setAttribute('aria-invalid', 'true')
    serverUrlError.textContent = msg
    serverUrlError.className = 'field-error-msg show'
  }

  /**
   * 渲染三大图源统一面板
   * @param {string|null} [focusSource]
   * @param {number} [focusIndex]
   */
  function renderProviderCards(focusSource = null, focusIndex = -1) {
    providerCardsContainer.replaceChildren()

    for (const provider of BUILTIN_PROVIDERS) {
      const card = document.createElement('div')
      card.className = 'provider-card'
      card.setAttribute('data-source', provider.source)

      const customList = customDomainsDraft[provider.source] || []
      const builtinList = provider.domains || []

      // 卡片头部
      const header = document.createElement('div')
      header.className = 'provider-card-header'

      const title = document.createElement('div')
      title.className = 'provider-card-title'
      const providerNameSpan = document.createElement('span')
      providerNameSpan.textContent = provider.name
      const providerBadgeSpan = document.createElement('span')
      providerBadgeSpan.className = 'provider-badge'
      providerBadgeSpan.textContent = provider.badge
      title.append(providerNameSpan, providerBadgeSpan)

      const summary = document.createElement('div')
      summary.className = 'provider-count-summary'
      summary.textContent = `${customList.length} 自定义 · ${builtinList.length} 内置`

      header.append(title, summary)
      card.appendChild(header)

      // 自定义分流区块
      const customSubgroup = document.createElement('div')
      customSubgroup.className = 'card-subgroup'

      const customTitle = document.createElement('div')
      customTitle.className = 'card-subgroup-title'
      const customTitleSpan = document.createElement('span')
      customTitleSpan.textContent = `自定义分流 (${customList.length})`
      customTitle.appendChild(customTitleSpan)
      customSubgroup.appendChild(customTitle)

      const customChipsWrap = document.createElement('div')
      customChipsWrap.className = 'custom-chips-wrap'
      customChipsWrap.setAttribute('role', 'list')

      if (customList.length === 0) {
        const emptyTip = document.createElement('div')
        emptyTip.className = 'empty-custom-tip'
        emptyTip.textContent = '暂无自定义分流域名（若该源有新镜像，可在上方输入添加）'
        customChipsWrap.appendChild(emptyTip)
      } else {
        customList.forEach((domain, idx) => {
          const chip = document.createElement('div')
          chip.className = 'domain-chip'
          chip.setAttribute('role', 'listitem')

          const text = document.createElement('span')
          text.className = 'chip-domain-text'
          text.textContent = domain
          text.title = domain

          const removeBtn = document.createElement('button')
          removeBtn.type = 'button'
          removeBtn.className = 'btn-remove'
          removeBtn.setAttribute('aria-label', `移除【${provider.name}】分流域名 ${domain}`)
          removeBtn.title = `移除 ${domain}`
          removeBtn.appendChild(
            createSvgIcon(
              [
                ['line', { x1: 18, y1: 6, x2: 6, y2: 18 }],
                ['line', { x1: 6, y1: 6, x2: 18, y2: 18 }],
              ],
              { size: 12 },
            ),
          )

          removeBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            customDomainsDraft[provider.source].splice(idx, 1)

            // 焦点回溯 (Focus Restoration)
            let nextFocusIndex = idx
            if (nextFocusIndex >= customDomainsDraft[provider.source].length) {
              nextFocusIndex = customDomainsDraft[provider.source].length - 1
            }
            renderProviderCards(provider.source, nextFocusIndex)
            updateDirtyState()
          })

          chip.append(text, removeBtn)
          customChipsWrap.appendChild(chip)
        })
      }

      customSubgroup.appendChild(customChipsWrap)
      card.appendChild(customSubgroup)

      // 内置分流区块 (可折叠抽屉)
      const builtinDrawer = document.createElement('details')
      builtinDrawer.className = 'builtin-drawer'

      const summaryElem = document.createElement('summary')
      const summaryLabel = document.createElement('span')
      summaryLabel.className = 'summary-label'
      summaryLabel.appendChild(
        createSvgIcon(
          [
            ['circle', { cx: 12, cy: 12, r: 10 }],
            ['line', { x1: 2, y1: 12, x2: 22, y2: 12 }],
            [
              'path',
              {
                d: 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z',
              },
            ],
          ],
          { size: 13 },
        ),
      )
      const summaryText = document.createElement('span')
      summaryText.textContent = `官方内置分流 (${builtinList.length} 个)`
      summaryLabel.appendChild(summaryText)

      const chevronIcon = createSvgIcon([['polyline', { points: '6 9 12 15 18 9' }]], {
        className: 'icon-svg drawer-chevron',
      })
      summaryElem.append(summaryLabel, chevronIcon)
      builtinDrawer.appendChild(summaryElem)

      const drawerContent = document.createElement('div')
      drawerContent.className = 'drawer-content'
      const builtinChipsWrap = document.createElement('div')
      builtinChipsWrap.className = 'builtin-chips'

      for (const d of builtinList) {
        const chip = document.createElement('span')
        chip.className = 'builtin-chip'
        chip.textContent = d
        builtinChipsWrap.appendChild(chip)
      }
      drawerContent.appendChild(builtinChipsWrap)
      builtinDrawer.appendChild(drawerContent)
      card.appendChild(builtinDrawer)

      providerCardsContainer.appendChild(card)
    }

    // 执行焦点复位
    if (typeof focusSource === 'string' && focusIndex >= 0) {
      const card = providerCardsContainer.querySelector(`[data-source="${focusSource}"]`)
      if (card) {
        const chips = card.querySelectorAll('.btn-remove')
        if (chips[focusIndex]) {
          chips[focusIndex].focus()
        } else if (chips.length > 0) {
          chips[chips.length - 1].focus()
        } else {
          domainInput.focus()
        }
      }
    }
  }

  // 4. 提示信息展示（通过静态隐藏 SVG 图标切换，零 innerHTML）
  let statusTimer = null
  function showStatus(text, type = 'success', autoDismiss = false) {
    if (statusTimer) clearTimeout(statusTimer)
    statusBox.className = `status-box ${type} show`
    statusText.textContent = text

    const activeIconKey = type === 'success' || type === 'warning' ? type : 'error'
    for (const icon of statusIcons) {
      icon.hidden = icon.dataset.statusIcon !== activeIconKey
    }

    if (autoDismiss) {
      statusTimer = setTimeout(() => {
        statusBox.className = 'status-box'
      }, 4000)
    }
  }

  function setDomainFeedback(msg) {
    domainFeedback.textContent = msg
    if (msg) {
      domainFeedback.className = 'domain-feedback show'
      domainInput.setAttribute('aria-invalid', 'true')
    } else {
      domainFeedback.className = 'domain-feedback'
      domainInput.removeAttribute('aria-invalid')
    }
  }

  let suggestTimer = null
  function setSuggestHint(msg) {
    if (suggestTimer) clearTimeout(suggestTimer)
    domainSuggestHint.textContent = msg
    if (msg) {
      domainSuggestHint.className = 'domain-suggest-hint show'
      suggestTimer = setTimeout(() => {
        domainSuggestHint.className = 'domain-suggest-hint'
      }, 3500)
    } else {
      domainSuggestHint.className = 'domain-suggest-hint'
    }
  }

  if (signal) {
    signal.addEventListener(
      'abort',
      () => {
        detachBeforeUnload()
        if (statusTimer) clearTimeout(statusTimer)
        if (suggestTimer) clearTimeout(suggestTimer)
      },
      { once: true },
    )
  }

  // 5. 域名智能预判切换
  domainInput.addEventListener('input', () => {
    setDomainFeedback('')
    const val = domainInput.value.trim()
    if (!val) {
      setSuggestHint('')
      return
    }

    const guessed = guessProviderFromDomain(val)
    if (guessed && guessed !== providerSelect.value) {
      providerSelect.value = guessed
      const p = BUILTIN_PROVIDERS.find((item) => item.source === guessed)
      setSuggestHint(`已根据域名特征自动切换目标为【${p?.name || guessed}】，可按需手动调整`)
    }
  })

  // 6. 域名追加（带全局唯一性排重校验，支持单项与多项批量粘贴）
  function handleAddDomain() {
    const raw = domainInput.value.trim()
    if (!raw) {
      setDomainFeedback('请输入要追加的分流域名')
      domainInput.focus()
      return
    }

    const targetSource = providerSelect.value
    const targetProvider = BUILTIN_PROVIDERS.find((p) => p.source === targetSource)

    const segments = raw
      .split(/[,，\s\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)

    const added = []
    const skippedInvalid = []
    const skippedCollisions = []

    // 0. 预解析纸间服务自身主机名，防范将自身服务作为图源分流添加
    let serverHost = ''
    const rawServer = serverUrlInput.value.trim()
    if (rawServer) {
      const validatedServer = validateServerUrl(rawServer)
      const parsedServer = validatedServer.ok ? URL.parse(validatedServer.url) : null
      if (parsedServer) {
        serverHost = parsedServer.hostname.toLowerCase()
      }
    }

    for (const segment of segments) {
      const domain = sanitizeDomain(segment)
      if (!domain || !isValidDomain(domain)) {
        skippedInvalid.push(segment)
        continue
      }

      if (serverHost && (domain === serverHost || domain.endsWith(`.${serverHost}`))) {
        skippedCollisions.push(`${domain}（为当前纸间服务自身地址，不可作为图源分流）`)
        continue
      }

      // 全局唯一性排重：所有域名在全系统仅允许出现一次，且防范父子域名重叠冲突
      const owner = findDomainOwner(domain, customDomainsDraft)
      if (owner) {
        const collisionMsg = formatDomainCollision(domain, owner, targetSource)
        if (collisionMsg) skippedCollisions.push(collisionMsg)
        continue
      }

      if (!customDomainsDraft[targetSource]) {
        customDomainsDraft[targetSource] = []
      }
      customDomainsDraft[targetSource].push(domain)
      added.push(domain)
    }

    if (added.length === 0) {
      if (skippedInvalid.length > 0) {
        setDomainFeedback(`域名格式不合法: ${skippedInvalid.join(', ')}`)
      } else if (skippedCollisions.length > 0) {
        setDomainFeedback(`域名冲突拦截: ${skippedCollisions.join('；')}`)
      }
      domainInput.focus()
      return
    }

    setDomainFeedback('')
    setSuggestHint('')
    domainInput.value = ''
    renderProviderCards()
    updateDirtyState()

    if (skippedCollisions.length > 0) {
      showStatus(
        `成功向【${targetProvider?.name}】添加 ${added.length} 个分流，其余冲突项已跳过: ${skippedCollisions.join('；')}`,
        'warning',
        true,
      )
    } else {
      showStatus(
        `成功向【${targetProvider?.name}】追加 ${added.length} 个分流域名`,
        'success',
        true,
      )
    }

    domainInput.focus()
  }

  addDomainBtn.addEventListener('click', handleAddDomain)
  domainInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault()
      handleAddDomain()
    }
  })

  // 监听输入框变更触发脏状态感知
  serverUrlInput.addEventListener('input', () => {
    clearServerUrlError()
    updateDirtyState()
  })
  tokenInput.addEventListener('input', () => {
    updateDirtyState()
  })
  enableNotificationsInput.addEventListener('change', async () => {
    const isEnabled = enableNotificationsInput.checked
    try {
      await chrome.storage.local.set({ enableNotifications: isEnabled })
      savedSnapshot.enableNotifications = isEnabled
      updateDirtyState()
      showStatus(
        isEnabled ? '已开启系统通知提示' : '已关闭系统通知提示（静默模式：仅保留工具栏图标角标）',
        'success',
        true,
      )
    } catch (err) {
      enableNotificationsInput.checked = savedSnapshot.enableNotifications
      updateDirtyState()
      showStatus(`保存通知设置失败: ${err?.message || '未知异常'}`, 'error', true)
    }
  })

  // 7. 加载已有配置并快照（含存量老数据自愈迁移）
  const stored = await chrome.storage.local.get({
    serverUrl: 'http://localhost:8000',
    token: '',
    enableNotifications: true,
    customDomains: {},
  })

  const migratedCustomMap = migrateCustomDomains(stored.customDomains)

  // 若从老格式迁移成功，异步保存以自愈存储
  if (Array.isArray(stored.customDomains)) {
    try {
      await chrome.storage.local.set({ customDomains: migratedCustomMap })
    } catch (err) {
      console.warn('[Paper Room] 迁移存储写回异常:', err)
    }
  }

  savedSnapshot = {
    serverUrl: stored.serverUrl || 'http://localhost:8000',
    token: stored.token || '',
    enableNotifications:
      stored.enableNotifications !== false && stored.enableNotifications !== 'false',
    customDomains: cloneCustomDomains(migratedCustomMap),
  }

  serverUrlInput.value = savedSnapshot.serverUrl
  tokenInput.value = savedSnapshot.token
  enableNotificationsInput.checked = savedSnapshot.enableNotifications
  customDomainsDraft = cloneCustomDomains(migratedCustomMap)
  renderProviderCards()
  updateDirtyState()

  // 8. 重置放弃修改
  resetBtn.addEventListener('click', () => {
    serverUrlInput.value = savedSnapshot.serverUrl
    tokenInput.value = savedSnapshot.token
    enableNotificationsInput.checked = savedSnapshot.enableNotifications
    customDomainsDraft = cloneCustomDomains(savedSnapshot.customDomains)
    clearServerUrlError()
    setDomainFeedback('')
    setSuggestHint('')
    renderProviderCards()
    updateDirtyState()
    showStatus('已放弃未保存的草稿修改，恢复为已保存配置', 'warning', true)
  })

  // 9. 保存配置（首个 await 前同步请求非本机服务源权限以保留用户手势）
  async function handleSave() {
    if (saveBtn.disabled) return
    const validated = validateServerUrl(serverUrlInput.value)
    if (!validated.ok) {
      setServerUrlError(validated.msg)
      serverUrlInput.focus()
      return
    }
    clearServerUrlError()
    serverUrlInput.value = validated.url

    const token = tokenInput.value.trim()
    const enableNotifications = enableNotificationsInput.checked

    saveBtn.disabled = true
    try {
      const perm = await requestServerOriginPermission(validated.url)
      if (!perm.granted) {
        const reason = perm.error ? `（${perm.error}）` : ''
        showStatus(
          `未获得访问 ${perm.originPattern} 的站点权限，配置未保存${reason}。请再次点击并允许浏览器授权弹窗。`,
          'error',
          false,
        )
        return
      }

      const persistedDomains = cloneCustomDomains(customDomainsDraft)
      await chrome.storage.local.set({
        serverUrl: validated.url,
        token,
        enableNotifications,
        customDomains: persistedDomains,
      })

      savedSnapshot = {
        serverUrl: validated.url,
        token,
        enableNotifications,
        customDomains: cloneCustomDomains(persistedDomains),
      }
      updateDirtyState()

      showStatus('配置已保存至本地，各图源分流与右键收录菜单已同步生效', 'success', true)
    } catch (err) {
      showStatus(`保存配置失败: ${err?.message || '未知异常'}`, 'error', true)
    } finally {
      saveBtn.disabled = false
    }
  }

  saveBtn.addEventListener('click', () => {
    void handleSave()
  })

  // 全局 Ctrl+S / Cmd+S 快捷键保存
  window.addEventListener(
    'keydown',
    (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (e.repeat) return
        void handleSave()
      }
    },
    signal ? { signal } : undefined,
  )

  // 10. 测试连接 (带 Loading 旋转动效、手势前置按需权限申请与 finally 定时器回收)
  testBtn.addEventListener('click', async () => {
    if (testBtn.disabled) return
    const validated = validateServerUrl(serverUrlInput.value)
    if (!validated.ok) {
      setServerUrlError(validated.msg)
      serverUrlInput.focus()
      return
    }
    clearServerUrlError()
    serverUrlInput.value = validated.url
    const token = tokenInput.value.trim()

    // 激活加载态（通过原生 hidden 切换静态图标，零 innerHTML）
    testBtn.disabled = true
    testBtn.setAttribute('aria-busy', 'true')
    if (testBtnIcon) testBtnIcon.hidden = true
    if (testBtnSpinner) testBtnSpinner.hidden = false
    testBtnText.textContent = '正在连接...'

    try {
      // 必须在首个 await 之前同步发起 permissions.request 以保留用户手势
      const perm = await requestServerOriginPermission(validated.url)
      if (!perm.granted) {
        const reason = perm.error ? `（${perm.error}）` : ''
        showStatus(
          `未获得访问 ${perm.originPattern} 的站点权限，无法测试连接${reason}。请再次点击并允许浏览器授权弹窗。`,
          'error',
        )
        return
      }

      showStatus('正在连接纸间阅览室服务...', 'warning', false)

      const headers = {}
      if (token) {
        headers['X-Auth-Token'] = token
        headers['Authorization'] = `Bearer ${token}`
      }

      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 8000)

      let resp
      try {
        resp = await fetch(`${validated.url}/api/auth/status`, {
          headers,
          signal: controller.signal,
        })
      } finally {
        clearTimeout(timeoutId)
      }

      if (!resp.ok) {
        showStatus(`服务器响应异常 (HTTP ${resp.status})，请检查服务状态`, 'error')
        return
      }

      const data = await resp.json()
      if (data.auth_required && !data.can_write) {
        showStatus('服务已成功连接，但当前口令缺少馆长写入权限', 'warning')
      } else {
        const roleLabel = data.role === 'admin' ? '馆长 (admin)' : data.role || '馆长'
        showStatus(`连接成功！具备纸间收录入库写入权限（角色: ${roleLabel}）`, 'success')
      }
    } catch (err) {
      if (err?.name === 'AbortError') {
        showStatus('连接超时 (8s)，请确认服务地址是否正确且在运行', 'error')
      } else {
        showStatus(`连接失败: ${err?.message || '无法访问目标服务器'}`, 'error')
      }
    } finally {
      testBtn.disabled = false
      testBtn.removeAttribute('aria-busy')
      if (testBtnIcon) testBtnIcon.hidden = false
      if (testBtnSpinner) testBtnSpinner.hidden = true
      testBtnText.textContent = '测试连接'
    }
  })
}

if (typeof document !== 'undefined' && document.getElementById('serverUrl')) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      void initOptionsPage()
    })
  } else {
    void initOptionsPage()
  }
}
