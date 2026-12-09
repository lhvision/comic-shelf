/**
 * 纸间 · Paper Room 浏览器扩展内置常量与工具函数
 */

export const BUILTIN_PROVIDERS = [
  {
    source: 'jm',
    name: '禁漫天堂',
    badge: 'JM',
    domains: [
      '18comic.vip',
      '18comic.ink',
      'jmcomic-zzz.one',
      'jmcomic-zzz.org',
      'comic18j-ada.space',
      'comic18j-ada.online',
      'comic18j-ada.work',
    ],
    keywords: ['18comic', 'jmcomic', 'comic18', 'jm-comic'],
  },
  {
    source: 'picacg',
    name: '哔咔漫画',
    badge: '哔咔',
    domains: ['manhuapica.com', 'picawang.com'],
    keywords: ['pica', 'picacomic', 'manhuapica', 'picawang'],
  },
  {
    source: 'copymanga',
    name: '拷贝漫画',
    badge: '拷贝',
    domains: ['mangacopy.com', 'copy4000.com'],
    keywords: ['copymanga', 'mangacopy', 'copy4000'],
  },
]

export const DEFAULT_DOMAINS = BUILTIN_PROVIDERS.flatMap((p) => p.domains)

/**
 * 创建空图源自定义分流映射字典
 */
export function createEmptyCustomDomainsMap() {
  return {
    jm: [],
    picacg: [],
    copymanga: [],
  }
}

/**
 * 清理并规范化单个域名字符串
 * 剥离协议头、尾部路径、端口号与前导通配符
 */
export function sanitizeDomain(raw) {
  if (!raw || typeof raw !== 'string') return ''
  return raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .replace(/^\*+\.?/, '')
    .replace(/:\d+$/, '')
    .toLowerCase()
}

/**
 * 校验域名合法性（支持标准域名、IPv4 或 localhost）
 */
export function isValidDomain(raw) {
  const clean = sanitizeDomain(raw)
  if (!clean || clean.length > 253) return false
  if (clean === 'localhost') return true
  const isIpv4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(clean)
  if (isIpv4) {
    const octets = clean.split('.')
    return octets.every((seg) => !/^0\d/.test(seg) && Number(seg) <= 255)
  }
  const labels = clean.split('.')
  if (labels.length < 2) return false
  if (
    !labels.every(
      (label) =>
        label.length > 0 && label.length <= 63 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label),
    )
  ) {
    return false
  }
  const tld = labels.at(-1)
  return /^[a-z]{2,}$/.test(tld) || /^xn--[a-z0-9-]{2,}$/.test(tld)
}

/**
 * 启发式猜测域名属于哪个图源（用于输入时智能切换推荐）
 */
export function guessProviderFromDomain(raw) {
  const clean = sanitizeDomain(raw)
  if (!clean) return null
  for (const provider of BUILTIN_PROVIDERS) {
    if (provider.keywords?.some((k) => clean.includes(k))) {
      return provider.source
    }
  }
  return null
}

/**
 * 查找指定域名是否已被某个图源占用，或与已有域名存在父子域名重叠冲突
 * @param {string} raw
 * @param {Record<string, string[]>} [customMap]
 * @returns {{ source: string, name: string, badge: string, isBuiltin: boolean, conflictType: 'exact' | 'subdomain' | 'parent', conflictDomain: string } | null}
 */
export function findDomainOwner(raw, customMap = {}) {
  const clean = sanitizeDomain(raw)
  if (!clean) return null

  // 辅助检测 candidate 与 target 的冲突关系
  function checkConflict(target) {
    const cleanTarget = sanitizeDomain(target)
    if (!cleanTarget) return null
    if (clean === cleanTarget) {
      return { type: 'exact', domain: cleanTarget }
    }
    if (clean.endsWith(`.${cleanTarget}`)) {
      return { type: 'subdomain', domain: cleanTarget }
    }
    if (cleanTarget.endsWith(`.${clean}`)) {
      return { type: 'parent', domain: cleanTarget }
    }
    return null
  }

  // 1. 优先查系统内置
  for (const provider of BUILTIN_PROVIDERS) {
    for (const d of provider.domains) {
      const conflict = checkConflict(d)
      if (conflict) {
        return {
          source: provider.source,
          name: provider.name,
          badge: provider.badge,
          isBuiltin: true,
          conflictType: conflict.type,
          conflictDomain: conflict.domain,
        }
      }
    }
  }

  // 2. 查自定义字典
  if (customMap && typeof customMap === 'object') {
    for (const provider of BUILTIN_PROVIDERS) {
      const list = customMap[provider.source]
      if (Array.isArray(list)) {
        for (const d of list) {
          const conflict = checkConflict(d)
          if (conflict) {
            return {
              source: provider.source,
              name: provider.name,
              badge: provider.badge,
              isBuiltin: false,
              conflictType: conflict.type,
              conflictDomain: conflict.domain,
            }
          }
        }
      }
    }
  }

  return null
}

/**
 * 将历史存储数据（一维数组或非标对象）平滑迁移为合法的 CustomDomainsMap，
 * 严格剔除内置重复项与跨图源重复项，满足全局唯一性约束。
 */
export function migrateCustomDomains(stored) {
  const result = createEmptyCustomDomainsMap()

  if (Array.isArray(stored)) {
    // 兼容历史一维数组: string[]
    for (const raw of stored) {
      const clean = sanitizeDomain(raw)
      if (!clean || !isValidDomain(clean)) continue
      if (findDomainOwner(clean, result)) continue
      const guessed = guessProviderFromDomain(clean) || 'jm'
      if (result[guessed]) {
        result[guessed].push(clean)
      }
    }
    return result
  }

  if (stored && typeof stored === 'object') {
    for (const provider of BUILTIN_PROVIDERS) {
      const list = stored[provider.source]
      if (Array.isArray(list)) {
        for (const raw of list) {
          const clean = sanitizeDomain(raw)
          if (!clean || !isValidDomain(clean)) continue
          if (findDomainOwner(clean, result)) continue
          result[provider.source].push(clean)
        }
      }
    }
  }

  return result
}

/**
 * 根据主机名查找匹配的图源来源定义（支持二级/子域名向后匹配）
 * @param {string} hostname
 * @param {Record<string, string[]>} [customMap]
 * @returns {{ source: string, name: string, badge: string, matchedDomain: string } | null}
 */
export function matchDomainToProvider(hostname, customMap = {}) {
  if (!hostname || typeof hostname !== 'string') return null
  const lowerHost = hostname.toLowerCase()

  for (const provider of BUILTIN_PROVIDERS) {
    const customList =
      customMap && Array.isArray(customMap[provider.source]) ? customMap[provider.source] : []
    const allDomainsForProvider = [...provider.domains, ...customList]

    for (const d of allDomainsForProvider) {
      const clean = sanitizeDomain(d)
      if (!clean) continue
      if (lowerHost === clean || lowerHost.endsWith(`.${clean}`)) {
        return {
          source: provider.source,
          name: provider.name,
          badge: provider.badge,
          matchedDomain: clean,
        }
      }
    }
  }

  return null
}

/**
 * 获取当前所有已生效的域名列表（内置 + 全图源自定义去重）
 * @param {Record<string, string[]>} [customMap]
 * @returns {string[]}
 */
export function getAllConfiguredDomains(customMap = {}) {
  const custom = customMap && typeof customMap === 'object' ? customMap : {}
  const list = [...DEFAULT_DOMAINS]
  for (const provider of BUILTIN_PROVIDERS) {
    if (Array.isArray(custom[provider.source])) {
      list.push(...custom[provider.source])
    }
  }
  return [...new Set(list.map(sanitizeDomain).filter(Boolean))]
}

/**
 * 计算纸间服务地址所需的按需主机权限模式；
 * 已被 manifest 静态 host_permissions 放行的本机 http://localhost 与 http://127.0.0.1 返回 null
 * @param {string} rawUrl
 * @returns {string | null}
 */
export function getOptionalOriginPattern(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null
  const parsed = URL.parse(rawUrl)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return null
  if (
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  ) {
    return null
  }
  return `${parsed.origin}/*`
}

const INVALID_SERVER_URL_MSG = '请输入合法的 URL 地址 (如 http://localhost:8000)'
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i
const NON_HOST_SCHEME_RE =
  /^(?:javascript|data|vbscript|file|ftp|blob|about|chrome|chrome-extension|mailto|ws|wss):/i
const SCHEMELESS_HOST_PORT_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*:\d+(?:[/?#]|$)/i
const LEADING_SLASH_RE = /^[/\\]/
const HTTP_PREFIX_RE = /^https?:/i
const HTTP_ORIGIN_RE = /^https?:\/\/[^/\\]/i

function parseIpv4Octets(hostname) {
  if (!hostname || !/^(\d{1,3}\.){3}\d{1,3}$/.test(hostname)) return null
  const octets = hostname.split('.').map(Number)
  return octets.every((n) => n >= 0 && n <= 255) ? octets : null
}

/**
 * 判断主机名是否为本机回环地址（localhost / *.localhost / 127.0.0.0/8 / [::1]）
 * @param {string} [rawHost]
 * @returns {boolean}
 */
export function isLoopbackHost(rawHost) {
  if (!rawHost || typeof rawHost !== 'string') return false
  const host = rawHost.trim().toLowerCase().replace(/\.$/, '')
  if (!host) return false
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '[::1]' || host === '::1') return true
  const octets = parseIpv4Octets(host)
  return Boolean(octets && octets[0] === 127)
}

/**
 * 判断主机名是否属于本机回环、局域网主机名（单标签主机名 / *.local）或 RFC1918 私网 IPv4（10/8、172.16/12、192.168/16）。
 * 无协议头输入仅在此类本地/内网主机上自动补全 `http://`，公网域名与公网 IP 一律自动补全 `https://`。
 * @param {string} [rawHost]
 * @returns {boolean}
 */
export function isLocalOrPrivateHost(rawHost) {
  if (!rawHost || typeof rawHost !== 'string') return false
  const host = rawHost.trim().toLowerCase().replace(/\.$/, '')
  if (!host) return false
  if (isLoopbackHost(host)) return true
  if (host.endsWith('.local')) return true
  if (!host.includes('.') && !host.startsWith('[')) return true
  const octets = parseIpv4Octets(host)
  if (!octets) return false
  if (octets[0] === 10) return true
  if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true
  return octets[0] === 192 && octets[1] === 168
}

/**
 * 判断给定服务 URL 是否使用了非本机回环的明文 `http://` 协议
 * @param {string} [rawUrl]
 * @returns {boolean}
 */
export function isCleartextRemoteHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false
  const parsed = URL.parse(rawUrl)
  if (!parsed || parsed.protocol !== 'http:') return false
  return !isLoopbackHost(parsed.hostname)
}

/**
 * 判断在当前服务地址与口令组合下，是否需要用户显式确认明文 HTTP 口令传输风险
 * @param {string} [serverUrl]
 * @param {string} [token]
 * @returns {boolean}
 */
export function requiresCleartextTokenConfirmation(serverUrl, token) {
  const cleanToken = typeof token === 'string' ? token.trim() : ''
  if (!cleanToken) return false
  return isCleartextRemoteHttpUrl(serverUrl)
}

/**
 * 校验并规范化纸间服务 URL（options 页与 service-worker 共用单一校验源）：
 * - 先大小写不敏感检测已有协议头（区分 hostname:port 与显式 scheme），杜绝 HTTPS:// 降级或 ftp/file/javascript 穿透；
 * - 无协议头时：本机回环、单标签内网名、`.local` 及 RFC1918 私网 IPv4 补 `http://`，公网域名/IP 强制补 `https://`；
 * - 拒绝前导斜杠/反斜杠及 `http://\` 等畸形起源；
 * - 拒绝凭据段（user:pass@）及查询参数/锚点（?/#），确保 API 路径拼接与通知展示安全。
 * @param {string} raw
 * @returns {{ ok: true, url: string } | { ok: false, msg: string }}
 */
export function validateServerUrl(raw) {
  const input = typeof raw === 'string' ? raw.trim() : ''
  if (!input) return { ok: false, msg: '服务地址不能为空' }

  if (LEADING_SLASH_RE.test(input) || (HTTP_PREFIX_RE.test(input) && !HTTP_ORIGIN_RE.test(input))) {
    return { ok: false, msg: INVALID_SERVER_URL_MSG }
  }

  const isSchemeless =
    !SCHEME_RE.test(input) ||
    (!NON_HOST_SCHEME_RE.test(input) && SCHEMELESS_HOST_PORT_RE.test(input))

  let normalized = input
  if (isSchemeless) {
    const probe = URL.parse(`http://${input}`)
    if (!probe || !probe.hostname) {
      return { ok: false, msg: INVALID_SERVER_URL_MSG }
    }
    const defaultScheme = isLocalOrPrivateHost(probe.hostname) ? 'http' : 'https'
    normalized = `${defaultScheme}://${input}`
  }

  const parsed = URL.parse(normalized)
  if (!parsed) return { ok: false, msg: INVALID_SERVER_URL_MSG }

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
