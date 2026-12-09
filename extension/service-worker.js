/**
 * 纸间 · Paper Room Chrome 扩展后台服务
 * 实现三大图源（禁漫、哔咔、拷贝）右键双模收录、智能图标直达与状态静默反馈
 */
import {
  DEFAULT_DOMAINS,
  sanitizeDomain,
  isValidDomain,
  matchDomainToProvider,
  migrateCustomDomains,
  getAllConfiguredDomains,
  getOptionalOriginPattern,
  requiresCleartextTokenConfirmation,
  validateServerUrl,
} from './constants.js'

/** @type {Map<string, { notifyOnFinish: boolean, settled: boolean }>} */
const IN_FLIGHT_MAP = new Map()

/**
 * 校验 URL 协议安全性（严格限定 http/https，防范 javascript:/file: 注入）
 */
function isSafeUrl(raw) {
  if (!raw || typeof raw !== 'string') return false
  const u = URL.parse(raw)
  return Boolean(u && (u.protocol === 'http:' || u.protocol === 'https:'))
}

/**
 * 从 URL 解析出图源、车号与站点名称
 * @param {string} rawUrl
 * @param {string|null} [sourceHint] 若提供 sourceHint，则严格限定调用该图源的提取器，杜绝跨源正则碰撞
 */
function resolveComicInfo(rawUrl, sourceHint = null) {
  if (!rawUrl || typeof rawUrl !== 'string') return null
  const u = URL.parse(rawUrl)
  if (!u) return null

  const pathname = u.pathname
  const hash = u.hash || ''

  // 1. 禁漫天堂：/album/<数字车号>（单话 /photo/ 为分卷 ID，必须解析为相册后方可入库）
  if (!sourceHint || sourceHint === 'jm') {
    const jm =
      pathname.match(/\/album\/(\d{3,10})(?!\d)/) || hash.match(/\/album\/(\d{3,10})(?!\d)/)
    if (jm) return { source: 'jm', id: jm[1], name: '禁漫天堂' }
  }

  // 2. 哔咔漫画：/(comic|comics)/<24位Hex>
  if (!sourceHint || sourceHint === 'picacg') {
    const pica =
      pathname.match(/\/(?:comic|comics)\/([0-9a-fA-F]{24})(?![0-9a-fA-F])/) ||
      hash.match(/\/(?:comic|comics)\/([0-9a-fA-F]{24})(?![0-9a-fA-F])/)
    if (pica) return { source: 'picacg', id: pica[1].toLowerCase(), name: '哔咔漫画' }
  }

  // 3. 拷贝漫画：/comic/<slug>（拦截 . / .. 路径穿越片段）
  if (!sourceHint || sourceHint === 'copymanga') {
    const copy =
      pathname.match(/\/comic\/([a-zA-Z0-9_\-.]+)/) || hash.match(/\/comic\/([a-zA-Z0-9_\-.]+)/)
    if (copy && copy[1] !== '.' && copy[1] !== '..') {
      return { source: 'copymanga', id: copy[1], name: '拷贝漫画' }
    }
  }

  return null
}

/**
 * 禁漫单话阅读页探测整部作品相册链接
 */
async function extractJmAlbumUrl(tabId) {
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        // 1. 优先寻找返回相册链接或目录链接 (如 /album/12345)
        const links = document.querySelectorAll('a[href*="/album/"]')
        for (const a of links) {
          const href = a.getAttribute('href') || ''
          const m = href.match(/\/album\/(\d{3,10})(?!\d)/)
          if (m) return `${window.location.origin}/album/${m[1]}`
        }
        // 2. 从页面内嵌的 script 标签文本中提取 series_id 或 album_id (适配 isolated world 隔离域)
        const scripts = document.querySelectorAll('script')
        for (const s of scripts) {
          const text = s.textContent || ''
          const m = text.match(/(?:series_id|album_id)\s*=\s*['"]?(\d{3,10})(?!\d)['"]?/)
          if (m) return `${window.location.origin}/album/${m[1]}`
        }
        return null
      },
    })
    return res?.result || null
  } catch {
    return null
  }
}

/**
 * 探测指定 Tab 上的漫画信息（先按域名反查图源，再执行该图源专属提取）
 * @param {{ id?: number, url?: string, pendingUrl?: string } | null} tab
 * @param {{ domains?: string[] | Record<string, string[]>, customDomains?: Record<string, string[]>, serverUrl?: string }} [options]
 */
async function detectComicFromTab(tab, options = {}) {
  const currentUrl = tab?.url || tab?.pendingUrl
  const parsedUrl = typeof currentUrl === 'string' ? URL.parse(currentUrl) : null
  if (!parsedUrl || (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:')) return null

  // 1. 若当前在纸间服务自身（通过 serverUrl 校验），绝不误判为外部漫画
  let serverUrl = options.serverUrl
  if (!serverUrl) {
    try {
      serverUrl = (await getConfig()).serverUrl
    } catch {
      // 单元测试或孤立调用容错
    }
  }
  if (serverUrl && isSafeUrl(serverUrl)) {
    const parsedServer = URL.parse(serverUrl)
    if (parsedServer && parsedUrl.origin === parsedServer.origin) return null
  }

  // 2. 域名白名单与图源确定性判定
  let customMap = {}
  if (options.customDomains) {
    customMap = migrateCustomDomains(options.customDomains)
  } else if (options.domains) {
    customMap = migrateCustomDomains(options.domains)
  } else {
    try {
      if (typeof chrome !== 'undefined' && chrome?.storage?.local) {
        const stored = await chrome.storage.local.get({ customDomains: {} })
        customMap = migrateCustomDomains(stored?.customDomains)
      }
    } catch {
      // 容错
    }
  }

  const matched = matchDomainToProvider(parsedUrl.hostname, customMap)
  if (!matched) return null

  const matchedSource = matched.source

  let targetUrl = currentUrl
  if (
    matchedSource === 'jm' &&
    targetUrl.includes('/photo/') &&
    typeof tab?.id === 'number' &&
    tab.id >= 0
  ) {
    const albumUrl = await extractJmAlbumUrl(tab.id)
    if (albumUrl) {
      targetUrl = albumUrl
    }
  }

  // 若仍为 /photo/ 单话阅读页且未提取到相册，返回无法提取相册标记
  if (matchedSource === 'jm' && /\/photo\/\d+/.test(targetUrl) && !/\/album\/\d+/.test(targetUrl)) {
    return { error: 'jm_photo_unresolved' }
  }

  const comic = resolveComicInfo(targetUrl, matchedSource)
  return comic ? { comic } : null
}

/**
 * 获取保存的配置（使用 storage.local 本地隔离存储，严禁敏感口令随 Google 账户同步上云）
 */
async function getConfig() {
  const data = await chrome.storage.local.get({
    serverUrl: 'http://localhost:8000',
    token: '',
    cleartextConfirmedOrigin: '',
    enableNotifications: true,
  })
  const serverUrl = (data.serverUrl || 'http://localhost:8000').trim().replace(/\/+$/, '')
  return {
    serverUrl,
    token: (data.token || '').trim(),
    cleartextConfirmedOrigin: (data.cleartextConfirmedOrigin || '').trim(),
    enableNotifications: data.enableNotifications !== false && data.enableNotifications !== 'false',
  }
}

/**
 * 安全打开新标签页（await + 异常兜底）
 * @param {string} url
 */
async function safeCreateTab(url) {
  if (!isSafeUrl(url)) return
  try {
    await chrome.tabs.create({ url })
  } catch (err) {
    console.warn('[Paper Room] 打开标签页异常:', err)
  }
}

/**
 * 安全打开扩展选项页（await + 异常兜底）
 */
async function safeOpenOptionsPage() {
  try {
    await chrome.runtime.openOptionsPage()
  } catch (err) {
    console.warn('[Paper Room] 打开选项页异常:', err)
  }
}

let badgeTimer = null
let badgeSeq = 0

/**
 * 设置工具栏图标 Badge 短提示（带单调序号守卫，防范并发 await 交错覆写与误清）
 * @param {string} text
 * @param {string} [color]
 * @param {{ autoClearMs?: number }} [options]
 */
async function setBadge(text, color, { autoClearMs = 4000 } = {}) {
  const seq = ++badgeSeq
  if (badgeTimer) {
    clearTimeout(badgeTimer)
    badgeTimer = null
  }
  try {
    await chrome.action.setBadgeText({ text })
    if (seq !== badgeSeq) return
    if (color) {
      await chrome.action.setBadgeBackgroundColor({ color })
      if (seq !== badgeSeq) return
    }
    if (text && autoClearMs > 0) {
      badgeTimer = setTimeout(() => {
        if (seq !== badgeSeq) return
        badgeTimer = null
        void (async () => {
          try {
            await chrome.action.setBadgeText({ text: '' })
          } catch {
            // 忽略清空 badge 时的异常
          }
        })()
      }, autoClearMs)
    }
  } catch {
    // 忽略在无法设置 badge 时的异常
  }
}

/**
 * 弹出系统通知并在点击时直达对应地址（受用户选项开关控制，并持久化至 storage 抗 SW 休眠）
 */
async function showNotification(title, message, targetUrl = null) {
  let enableNotifications = true
  try {
    ;({ enableNotifications } = await getConfig())
  } catch {
    // 容错：无法读取配置时默认允许通知
  }
  if (!enableNotifications) return

  const notifId = `paper-room-${crypto.randomUUID()}`
  let persistedKey = null
  try {
    if (targetUrl && isSafeUrl(targetUrl)) {
      persistedKey = `notif_${notifId}`
      await chrome.storage.local.set({
        [persistedKey]: { url: targetUrl, createdAt: Date.now() },
      })
    }
    await chrome.notifications.create(notifId, {
      type: 'basic',
      iconUrl: 'icons/icon-128.png',
      title,
      message,
      priority: 1,
    })
  } catch (err) {
    if (persistedKey) {
      try {
        await chrome.storage.local.remove(persistedKey)
      } catch {
        // 忽略清理失败
      }
    }
    console.warn('[Paper Room] 创建通知异常:', err)
  }
}

function buildUrlPatterns(domains) {
  const patterns = []
  for (const d of domains) {
    if (!d || typeof d !== 'string') continue
    const clean = sanitizeDomain(d)
    if (!clean || !isValidDomain(clean)) continue

    // 区分 IPv4 地址 / localhost 与标准域名（与 isValidDomain 保持单一校验源，支持 Punycode TLD）
    const isIpOrLocalhost = /^(\d{1,3}\.){3}\d{1,3}$/.test(clean) || clean === 'localhost'
    if (isIpOrLocalhost) {
      patterns.push(`*://${clean}/*`)
    } else {
      patterns.push(`*://*.${clean}/*`)
    }
  }
  return [...new Set(patterns)]
}

/**
 * 将 chrome.contextMenus.create 回调模式封装为 Promise（严格检查 runtime.lastError）
 * @param {Record<string, unknown>} props
 * @returns {Promise<void>}
 */
function createContextMenu(props) {
  return new Promise((resolve, reject) => {
    try {
      chrome.contextMenus.create(props, () => {
        const lastError = chrome.runtime?.lastError
        if (lastError) {
          reject(new Error(lastError.message || String(lastError)))
        } else {
          resolve()
        }
      })
    } catch (err) {
      reject(err)
    }
  })
}

let menuRebuildQueue = Promise.resolve()

/**
 * 执行单次右键菜单重建（仅由 registerContextMenu 串行队列调用）
 */
async function rebuildContextMenuOnce() {
  const data = await chrome.storage.local.get({ customDomains: {} })
  const customMap = migrateCustomDomains(data.customDomains)
  const allDomains = getAllConfiguredDomains(customMap)
  let documentUrlPatterns = buildUrlPatterns(allDomains)
  if (documentUrlPatterns.length === 0) {
    documentUrlPatterns = buildUrlPatterns(DEFAULT_DOMAINS)
  }

  await chrome.contextMenus.removeAll()
  try {
    await createContextMenu({
      id: 'paper-room-import-item',
      title: '收录至纸间',
      contexts: ['link', 'page'],
      documentUrlPatterns,
    })
  } catch (err) {
    console.warn('注册右键菜单失败，回退默认规则:', err)
    const fallbackPatterns = buildUrlPatterns(DEFAULT_DOMAINS)
    try {
      await createContextMenu({
        id: 'paper-room-import-item',
        title: '收录至纸间',
        contexts: ['link', 'page'],
        documentUrlPatterns: fallbackPatterns,
      })
    } catch (fallbackErr) {
      console.warn('[Paper Room] 回退注册右键菜单失败:', fallbackErr)
    }
  }
}

/**
 * 仅在已配置的漫画图源站点注册右键菜单（通过模块级串行队列消除并发重入与重复 ID 竞态）
 */
function registerContextMenu() {
  const previous = menuRebuildQueue
  const next = (async () => {
    await previous
    try {
      await rebuildContextMenuOnce()
    } catch (err) {
      // 单次失败不阻断后续队列任务，也不令 onStartup 中断后续清理
      console.warn('[Paper Room] 重建右键菜单异常:', err)
    }
  })()
  menuRebuildQueue = next
  return next
}

/**
 * 检查存量自定义域名存储格式并执行单向自愈升级
 */
async function ensureMigratedStorage() {
  try {
    const data = await chrome.storage.local.get('customDomains')
    if (Array.isArray(data.customDomains)) {
      const migrated = migrateCustomDomains(data.customDomains)
      await chrome.storage.local.set({ customDomains: migrated })
    }
  } catch (err) {
    console.warn('[Paper Room] 迁移存储异常:', err)
  }
}

/**
 * 清理本地存储中超时的通知 ID 映射（保留 24 小时以内，防范长期会话累积泄露）
 */
async function pruneStaleNotifications() {
  try {
    const all = await chrome.storage.local.get(null)
    const now = Date.now()
    const maxAge = 24 * 60 * 60 * 1000 // 24小时
    const keysToRemove = Object.keys(all).filter((k) => {
      if (!k.startsWith('notif_')) return false
      const val = all[k]
      if (val && typeof val === 'object' && val.createdAt) {
        return now - val.createdAt > maxAge
      }
      return true
    })
    if (keysToRemove.length > 0) {
      await chrome.storage.local.remove(keysToRemove)
    }
  } catch {
    // 忽略清理异常
  }
}

/**
 * 执行漫画收录操作并反馈状态与跳转目标
 * @param {{ source: string, id: string, name: string }} comic
 * @param {{ openTab?: boolean, silent?: boolean }} options
 * @returns {Promise<{ ok: boolean, detailUrl?: string, fromCache?: boolean }>}
 */
async function importComic(comic, { openTab = false, silent = false } = {}) {
  // 防重入与并发风暴防护：如果同一漫画正在收录中，阻断重复请求；
  // 若先导为静默预热而用户随后显式右键触发，则升格终态反馈确保角标完整收口
  const inFlightKey = `${comic.source}:${comic.id}`
  const existingFlight = IN_FLIGHT_MAP.get(inFlightKey)
  if (existingFlight) {
    if (!silent && !existingFlight.settled) {
      existingFlight.notifyOnFinish = true
      await setBadge('...', '#d97706', { autoClearMs: 0 })
      await showNotification(
        '正在收录中',
        `《${comic.name}》车号 ${comic.id} 正在处理中，请勿重复点击。`,
      )
    }
    return { ok: false }
  }
  const flight = { notifyOnFinish: !silent, settled: false }
  IN_FLIGHT_MAP.set(inFlightKey, flight)

  let serverUrl = 'http://localhost:8000'
  try {
    const config = await getConfig()
    const validatedServer = validateServerUrl(config.serverUrl)
    const { token } = config

    if (!validatedServer.ok) {
      flight.settled = true
      await setBadge('ERR', '#e5484d')
      await showNotification(
        '纸间服务地址无效',
        `请先在扩展选项页配置有效的纸间服务地址：${validatedServer.msg}`,
      )
      await safeOpenOptionsPage()
      return { ok: false }
    }
    serverUrl = validatedServer.url

    const serverOrigin = URL.parse(serverUrl)?.origin || ''
    if (
      requiresCleartextTokenConfirmation(serverUrl, token) &&
      config.cleartextConfirmedOrigin !== serverOrigin
    ) {
      flight.settled = true
      await setBadge('WARN', '#d97706')
      await showNotification(
        '明文 HTTP 口令传输已拦截',
        `当前服务地址（${serverOrigin}）使用未加密 http:// 且配置了口令，请改用 https:// 或在扩展选项页确认明文传输风险。`,
      )
      await safeOpenOptionsPage()
      return { ok: false }
    }

    const originPattern = getOptionalOriginPattern(serverUrl)
    if (originPattern && typeof chrome !== 'undefined' && chrome?.permissions?.contains) {
      let hasPermission = false
      try {
        hasPermission = Boolean(await chrome.permissions.contains({ origins: [originPattern] }))
      } catch (err) {
        console.warn('[Paper Room] 检查主机权限异常:', err)
      }
      if (!hasPermission) {
        flight.settled = true
        await setBadge('PERM', '#e5484d')
        await showNotification(
          '缺少远程服务访问权限',
          `尚未授权访问 ${originPattern}，请在弹出的选项页点击「测试连接」或「保存配置」完成授权。`,
        )
        await safeOpenOptionsPage()
        return { ok: false }
      }
    }

    if (!silent) {
      await setBadge('...', '#766e62', { autoClearMs: 0 })
    }

    const headers = { 'Content-Type': 'application/json' }
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
    }

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 60000)

    let response
    try {
      response = await fetch(`${serverUrl}/api/library/import`, {
        method: 'POST',
        headers,
        ...(token ? { redirect: 'error' } : {}),
        body: JSON.stringify({
          id: comic.id,
          source: comic.source,
          prefetch_covers: 4,
          prefetch_all: false,
          refresh: false,
        }),
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timeoutId)
    }

    if (response.status === 401 || response.status === 403) {
      flight.settled = true
      await setBadge('AUTH', '#e5484d')
      await showNotification(
        '纸间访问认证失败',
        '馆长口令未配置或无效。右键点击插件图标选择「选项」配置正确口令。',
      )
      await safeOpenOptionsPage()
      return { ok: false }
    }

    if (!response.ok) {
      flight.settled = true
      let detailMsg = response.statusText || `HTTP ${response.status}`
      try {
        const errJson = await response.json()
        if (errJson && errJson.detail) {
          detailMsg =
            typeof errJson.detail === 'string' ? errJson.detail : JSON.stringify(errJson.detail)
        }
      } catch {
        // 无法解析 JSON 错误，保留默认状态文本
      }
      await setBadge('ERR', '#e5484d')
      await showNotification('收录失败', `[${comic.name}] ${detailMsg}`)
      return { ok: false }
    }

    const result = await response.json()
    const rawTitle = result?.meta?.title
    const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle : comic.id
    const rawSourceId = result?.meta?.source_id
    const sourceId =
      typeof rawSourceId === 'string' && rawSourceId && rawSourceId !== '.' && rawSourceId !== '..'
        ? rawSourceId
        : comic.id
    const detailUrl = `${serverUrl}/comic/${encodeURIComponent(comic.source)}/${encodeURIComponent(sourceId)}`

    flight.settled = true
    if (flight.notifyOnFinish) {
      if (result.from_cache) {
        await setBadge('已在', '#d97706')
        await showNotification(
          '该漫画已在书库中',
          `《${title}》\n已收藏于纸间，点击立即前往阅读`,
          detailUrl,
        )
      } else {
        await setBadge('✓', '#3f6d4e')
        await showNotification(
          '收录成功',
          `《${title}》\n已纳进书库并在后台就绪，点击立即阅读`,
          detailUrl,
        )
      }
    }

    if (openTab) {
      await safeCreateTab(detailUrl)
    }

    return { ok: true, detailUrl, fromCache: Boolean(result.from_cache) }
  } catch (error) {
    flight.settled = true
    await setBadge('ERR', '#e5484d')
    const isTimeout = error?.name === 'AbortError'
    const safeOrigin = URL.parse(serverUrl)?.origin ?? serverUrl
    const msg = isTimeout
      ? '请求超时（60s），请检查网络或纸间服务响应'
      : `无法连接到纸间服务（${safeOrigin}），请检查服务是否启动。`
    await showNotification('连接纸间失败', msg)
    return { ok: false }
  } finally {
    flight.settled = true
    IN_FLIGHT_MAP.delete(inFlightKey)
  }
}

if (typeof chrome !== 'undefined' && chrome?.runtime) {
  // 扩展安装或更新时注册并自愈旧版存储格式（严格串行：先迁移再建菜单）
  chrome.runtime.onInstalled.addListener(async () => {
    await ensureMigratedStorage()
    await registerContextMenu()
  })

  // 浏览器冷启动时防丢容灾并清理陈旧通知与遗留徽标
  chrome.runtime.onStartup.addListener(async () => {
    await setBadge('')
    await ensureMigratedStorage()
    await registerContextMenu()
    await pruneStaleNotifications()
  })

  // 配置中的自定义域名变化时实时动态刷新菜单匹配规则
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'local' && changes.customDomains) {
      await registerContextMenu()
    }
  })

  // 点击扩展图标根据当前上下文智能跳转
  chrome.action.onClicked.addListener(async (tab) => {
    let currentTab = tab

    // 1. 若 tab 或 tab.url 缺失，主动通过 chrome.tabs.get 容灾获取
    if (!currentTab?.url && typeof currentTab?.id === 'number' && currentTab.id >= 0) {
      try {
        currentTab = await chrome.tabs.get(currentTab.id)
      } catch (err) {
        console.warn('[Paper Room] 获取 Tab 详情异常:', err)
      }
    }

    const { serverUrl: rawServerUrl } = await getConfig()
    const validatedServer = validateServerUrl(rawServerUrl)
    if (!validatedServer.ok) {
      await safeOpenOptionsPage()
      return
    }
    const serverUrl = validatedServer.url

    // 2. 若当前在支持的外部漫画页面（禁漫、哔咔、拷贝），一键收录并直达纸间详情页
    const detection = await detectComicFromTab(currentTab, { serverUrl })
    if (detection?.error === 'jm_photo_unresolved') {
      await setBadge('!', '#e5484d')
      await showNotification(
        '无法识别相册车号',
        '禁漫单话阅读链接无法直接入库，请在相册主页点击扩展图标。',
      )
      return
    }

    if (detection?.comic) {
      const { comic } = detection
      const detailUrl = `${serverUrl}/comic/${encodeURIComponent(comic.source)}/${encodeURIComponent(comic.id)}`
      // 立即直达纸间本子详情页（解决系统通知拦截/只有声音无法点击直达的痛点）
      await safeCreateTab(detailUrl)
      // 后台静默预热作品（纯页面跳转交互，绝不显示「已在」或「✓」等入库角标与通知，避免用户误解）
      await importComic(comic, { openTab: false, silent: true })
      return
    }

    // 3. 常规网页上下文：直达纸间书架主站
    await safeCreateTab(serverUrl)
  })

  // 点击系统通知直达对应漫画阅读详情页（仅允许打开当前纸间服务同源链接，防范存储篡改跳出）
  chrome.notifications.onClicked.addListener(async (notificationId) => {
    const key = `notif_${notificationId}`
    try {
      const data = await chrome.storage.local.get(key)
      const stored = data[key]
      const targetUrl = typeof stored === 'object' ? stored?.url : stored
      if (stored !== undefined) {
        await chrome.storage.local.remove(key)
      }
      if (targetUrl && isSafeUrl(targetUrl)) {
        const { serverUrl: rawServerUrl } = await getConfig()
        const validatedServer = validateServerUrl(rawServerUrl)
        const parsedTarget = URL.parse(targetUrl)
        const parsedServer = validatedServer.ok ? URL.parse(validatedServer.url) : null
        if (parsedTarget && parsedServer && parsedTarget.origin === parsedServer.origin) {
          await safeCreateTab(targetUrl)
        }
      }
    } catch (err) {
      console.warn('[Paper Room] 处理通知点击异常:', err)
    }
    try {
      await chrome.notifications.clear(notificationId)
    } catch (err) {
      console.warn('[Paper Room] 清理通知异常:', err)
    }
  })

  // 关闭或忽略通知时清理本地存储映射
  chrome.notifications.onClosed.addListener(async (notificationId) => {
    const key = `notif_${notificationId}`
    try {
      await chrome.storage.local.remove(key)
    } catch (err) {
      console.warn('[Paper Room] 清理通知映射异常:', err)
    }
  })

  // 监听右键菜单点击
  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId !== 'paper-room-import-item') return

    const pageUrl = info.pageUrl || tab?.url
    let targetUrl = info.linkUrl || pageUrl

    // 1. 基础安全性与 URL 格式校验（防范 javascript:/file: 等非法协议）
    const parsed = typeof targetUrl === 'string' ? URL.parse(targetUrl) : null
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      await setBadge('!', '#e5484d')
      await showNotification(
        '无法识别漫画来源',
        'URL 格式无效或不安全，请在漫画详情页或卡片链接上右键。',
      )
      return
    }

    // 1.5 防纸间自身回环（即使配置了宽泛父域，也不将自身页面送入导入接口）
    try {
      const { serverUrl } = await getConfig()
      const validatedServer = validateServerUrl(serverUrl)
      const parsedServer = validatedServer.ok ? URL.parse(validatedServer.url) : null
      if (parsedServer && parsed.origin === parsedServer.origin) {
        return
      }
    } catch {
      // 容错
    }

    // 2. 域名白名单与图源判定（优先前置执行，非合法图源绝不注入提取脚本）
    const data = await chrome.storage.local.get({ customDomains: {} })
    const customMap = migrateCustomDomains(data.customDomains)
    const matched = matchDomainToProvider(parsed.hostname, customMap)

    if (!matched) {
      await setBadge('!', '#e5484d')
      await showNotification(
        '无法识别漫画来源',
        '目标链接不属于已配置的图源分流域名（支持禁漫、哔咔、拷贝），请在漫画卡片上右键。',
      )
      return
    }

    // 3. 禁漫专用：相册链接自愈与阅读页相册提取（仅对经认证的 JM 域名执行）
    if (matched.source === 'jm') {
      const parsedPage = typeof pageUrl === 'string' ? URL.parse(pageUrl) : null
      const pageIsJm = Boolean(
        parsedPage &&
        (parsedPage.protocol === 'http:' || parsedPage.protocol === 'https:') &&
        matchDomainToProvider(parsedPage.hostname, customMap)?.source === 'jm',
      )
      if (
        info.linkUrl &&
        info.linkUrl.includes('/photo/') &&
        pageIsJm &&
        pageUrl.includes('/album/')
      ) {
        targetUrl = pageUrl
      } else if (
        !info.linkUrl &&
        targetUrl.includes('/photo/') &&
        typeof tab?.id === 'number' &&
        tab.id >= 0
      ) {
        const albumUrl = await extractJmAlbumUrl(tab.id)
        if (albumUrl) {
          targetUrl = albumUrl
        }
      }

      if (/\/photo\/\d+/.test(targetUrl) && !/\/album\/\d+/.test(targetUrl)) {
        await setBadge('!', '#e5484d')
        await showNotification(
          '无法识别相册车号',
          '禁漫单话阅读链接无法直接入库，请在相册主页空白处或封面链接上右键收录。',
        )
        return
      }
    }

    // 4. 执行专属图源解析提取
    const comic = resolveComicInfo(targetUrl, matched.source)

    if (!comic) {
      await setBadge('!', '#e5484d')
      await showNotification(
        '无法识别漫画来源',
        `目标链接未能识别为有效的【${matched.name}】漫画页面，请在漫画详情页或卡片链接上右键。`,
      )
      return
    }

    await importComic(comic, { openTab: false })
  })
}

export {
  resolveComicInfo,
  buildUrlPatterns,
  isSafeUrl,
  detectComicFromTab,
  setBadge,
  registerContextMenu,
  importComic,
}
