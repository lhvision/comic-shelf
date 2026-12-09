import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import {
  isSafeUrl,
  resolveComicInfo,
  buildUrlPatterns,
  detectComicFromTab,
  setBadge,
  registerContextMenu,
  importComic,
} from '../../extension/service-worker.js'
import {
  sanitizeDomain,
  isValidDomain,
  BUILTIN_PROVIDERS,
  DEFAULT_DOMAINS,
  createEmptyCustomDomainsMap,
  guessProviderFromDomain,
  findDomainOwner,
  migrateCustomDomains,
  matchDomainToProvider,
  getAllConfiguredDomains,
  getOptionalOriginPattern,
  isLoopbackHost,
  isLocalOrPrivateHost,
  requiresCleartextTokenConfirmation,
  validateServerUrl,
} from '../../extension/constants.js'
import { initOptionsPage } from '../../extension/options.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const extensionDir = path.resolve(__dirname, '../../extension')

type AsyncVoidFn = () => Promise<void>
type ListenerFn = (cb: (...args: unknown[]) => unknown) => void
type FetchFn = typeof globalThis.fetch

interface ChromeMock {
  runtime: {
    lastError: { message: string } | null
    openOptionsPage: ReturnType<typeof vi.fn<AsyncVoidFn>>
    onInstalled: { addListener: ReturnType<typeof vi.fn<ListenerFn>> }
    onStartup: { addListener: ReturnType<typeof vi.fn<ListenerFn>> }
  }
  storage: {
    local: {
      get: ReturnType<
        typeof vi.fn<
          (keys?: string | Record<string, unknown> | null) => Promise<Record<string, unknown>>
        >
      >
      set: ReturnType<typeof vi.fn<(items: Record<string, unknown>) => Promise<void>>>
      remove: ReturnType<typeof vi.fn<(keys: string | string[]) => Promise<void>>>
    }
    onChanged: { addListener: ReturnType<typeof vi.fn<ListenerFn>> }
  }
  action: {
    setBadgeText: ReturnType<typeof vi.fn<(details: { text: string }) => Promise<void>>>
    setBadgeBackgroundColor: ReturnType<typeof vi.fn<(details: { color: string }) => Promise<void>>>
    onClicked: { addListener: ReturnType<typeof vi.fn<ListenerFn>> }
  }
  notifications: {
    create: ReturnType<
      typeof vi.fn<(id: string, options: Record<string, unknown>) => Promise<string>>
    >
    clear: ReturnType<typeof vi.fn<(id: string) => Promise<boolean>>>
    onClicked: { addListener: ReturnType<typeof vi.fn<ListenerFn>> }
    onClosed: { addListener: ReturnType<typeof vi.fn<ListenerFn>> }
  }
  contextMenus: {
    removeAll: ReturnType<typeof vi.fn<AsyncVoidFn>>
    create: ReturnType<
      typeof vi.fn<
        (props: { id: string; documentUrlPatterns?: string[] }, cb?: () => void) => string
      >
    >
    onClicked: { addListener: ReturnType<typeof vi.fn<ListenerFn>> }
  }
  tabs: {
    create: ReturnType<typeof vi.fn<(props: { url: string }) => Promise<{ id: number }>>>
    get: ReturnType<typeof vi.fn<(id: number) => Promise<{ id: number; url?: string }>>>
  }
  permissions: {
    contains: ReturnType<typeof vi.fn<(perms: { origins?: string[] }) => Promise<boolean>>>
    request: ReturnType<typeof vi.fn<(perms: { origins?: string[] }) => Promise<boolean>>>
    remove: ReturnType<typeof vi.fn<(perms: { origins?: string[] }) => Promise<boolean>>>
  }
}

function createChromeMock(initialStorage: Record<string, unknown> = {}): {
  chrome: ChromeMock
  store: Record<string, unknown>
} {
  const store: Record<string, unknown> = {
    serverUrl: 'http://localhost:8000',
    token: '',
    enableNotifications: true,
    customDomains: {},
    ...initialStorage,
  }

  const chrome: ChromeMock = {
    runtime: {
      lastError: null,
      openOptionsPage: vi.fn<AsyncVoidFn>().mockResolvedValue(undefined),
      onInstalled: { addListener: vi.fn<ListenerFn>() },
      onStartup: { addListener: vi.fn<ListenerFn>() },
    },
    storage: {
      local: {
        get: vi
          .fn<
            (keys?: string | Record<string, unknown> | null) => Promise<Record<string, unknown>>
          >()
          .mockImplementation(async (keys?: string | Record<string, unknown> | null) => {
            if (keys === null || keys === undefined) return { ...store }
            if (typeof keys === 'string') {
              return keys in store ? { [keys]: store[keys] } : {}
            }
            const result: Record<string, unknown> = {}
            for (const [k, defVal] of Object.entries(keys)) {
              result[k] = k in store ? store[k] : defVal
            }
            return result
          }),
        set: vi
          .fn<(items: Record<string, unknown>) => Promise<void>>()
          .mockImplementation(async (items: Record<string, unknown>) => {
            Object.assign(store, items)
          }),
        remove: vi
          .fn<(keys: string | string[]) => Promise<void>>()
          .mockImplementation(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys]
            for (const k of list) delete store[k]
          }),
      },
      onChanged: { addListener: vi.fn<ListenerFn>() },
    },
    action: {
      setBadgeText: vi
        .fn<(details: { text: string }) => Promise<void>>()
        .mockResolvedValue(undefined),
      setBadgeBackgroundColor: vi
        .fn<(details: { color: string }) => Promise<void>>()
        .mockResolvedValue(undefined),
      onClicked: { addListener: vi.fn<ListenerFn>() },
    },
    notifications: {
      create: vi
        .fn<(id: string, options: Record<string, unknown>) => Promise<string>>()
        .mockResolvedValue('notif-id'),
      clear: vi.fn<(id: string) => Promise<boolean>>().mockResolvedValue(true),
      onClicked: { addListener: vi.fn<ListenerFn>() },
      onClosed: { addListener: vi.fn<ListenerFn>() },
    },
    contextMenus: {
      removeAll: vi.fn<AsyncVoidFn>().mockResolvedValue(undefined),
      create: vi
        .fn<(props: { id: string; documentUrlPatterns?: string[] }, cb?: () => void) => string>()
        .mockImplementation((_props, cb?: () => void) => {
          cb?.()
          return 'paper-room-import-item'
        }),
      onClicked: { addListener: vi.fn<ListenerFn>() },
    },
    tabs: {
      create: vi
        .fn<(props: { url: string }) => Promise<{ id: number }>>()
        .mockResolvedValue({ id: 99 }),
      get: vi
        .fn<(id: number) => Promise<{ id: number; url?: string }>>()
        .mockResolvedValue({ id: 1, url: 'https://18comic.vip/album/123456' }),
    },
    permissions: {
      contains: vi
        .fn<(perms: { origins?: string[] }) => Promise<boolean>>()
        .mockResolvedValue(true),
      request: vi.fn<(perms: { origins?: string[] }) => Promise<boolean>>().mockResolvedValue(true),
      remove: vi.fn<(perms: { origins?: string[] }) => Promise<boolean>>().mockResolvedValue(true),
    },
  }

  return { chrome, store }
}

function setGlobalChrome(mock: ChromeMock | undefined) {
  Object.defineProperty(globalThis, 'chrome', {
    value: mock,
    writable: true,
    configurable: true,
  })
}

function loadOptionsBodyHtml(): string {
  const html = fs.readFileSync(path.join(extensionDir, 'options.html'), 'utf-8')
  const match = html.match(/<body>([\s\S]*?)<\/body>/i)
  const rawBody = match?.[1] ?? ''
  return rawBody.replace(/<script[\s\S]*?<\/script>/gi, '')
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve()
  }
}

describe('extension service-worker', () => {
  describe('isSafeUrl', () => {
    it('accepts valid http and https URLs', () => {
      expect(isSafeUrl('http://localhost:8000')).toBe(true)
      expect(isSafeUrl('https://18comic.vip/album/12345')).toBe(true)
    })

    it('rejects unsafe protocols or invalid strings', () => {
      expect(isSafeUrl('javascript:alert(1)')).toBe(false)
      expect(isSafeUrl('data:text/html,<h1>hi</h1>')).toBe(false)
      expect(isSafeUrl('file:///etc/passwd')).toBe(false)
      expect(isSafeUrl('')).toBe(false)
      expect(isSafeUrl(null as unknown as string)).toBe(false)
    })
  })

  describe('resolveComicInfo', () => {
    it('resolves JM comic albums correctly', () => {
      const res = resolveComicInfo('https://18comic.vip/album/123456/title-slug')
      expect(res).toEqual({
        source: 'jm',
        id: '123456',
        name: '禁漫天堂',
      })
    })

    it('refuses JM single chapter photo URLs as direct comic IDs', () => {
      // Photo URLs are individual episode IDs, not album IDs
      const res = resolveComicInfo('https://18comic.vip/photo/123456')
      expect(res).toBeNull()
    })

    it('resolves Picacg web sharing URLs', () => {
      const res = resolveComicInfo(
        'https://picawang.com/comic/5ebe89bf89196b0559e21bf4?from=search',
      )
      expect(res).toEqual({
        source: 'picacg',
        id: '5ebe89bf89196b0559e21bf4',
        name: '哔咔漫画',
      })
    })

    it('resolves CopyManga comic URLs', () => {
      const res = resolveComicInfo(
        'https://mangacopy.com/comic/xiangyaochengweiyingzhishilizhe/chapter/1',
      )
      expect(res).toEqual({
        source: 'copymanga',
        id: 'xiangyaochengweiyingzhishilizhe',
        name: '拷贝漫画',
      })
    })

    it('returns null for unrelated sites or unparseable URLs', () => {
      expect(resolveComicInfo('https://google.com')).toBeNull()
      expect(resolveComicInfo('https://github.com/torvalds/linux')).toBeNull()
      expect(resolveComicInfo('not-a-url')).toBeNull()
    })

    it('rejects dot-segment traversal slugs (. and ..) for CopyManga', () => {
      expect(resolveComicInfo('https://mangacopy.com/#/comic/.')).toBeNull()
      expect(resolveComicInfo('https://mangacopy.com/#/comic/..')).toBeNull()
      expect(resolveComicInfo('https://mangacopy.com/#/comic/../secret', 'copymanga')).toBeNull()
      expect(resolveComicInfo('https://mangacopy.com/comic/valid.slug-1', 'copymanga')).toEqual({
        source: 'copymanga',
        id: 'valid.slug-1',
        name: '拷贝漫画',
      })
    })
  })

  describe('buildUrlPatterns', () => {
    it('generates wildcard pattern for standard hostnames', () => {
      const patterns = buildUrlPatterns(['18comic.vip', 'mangacopy.com'])
      expect(patterns).toContain('*://*.18comic.vip/*')
      expect(patterns).toContain('*://*.mangacopy.com/*')
    })

    it('strips leading wildcards, protocols, paths, and ports', () => {
      const patterns = buildUrlPatterns([
        '*.18comic.vip',
        'https://copymanga.com/comic/123',
        'jmcomic.me:443',
      ])
      expect(patterns).toEqual([
        '*://*.18comic.vip/*',
        '*://*.copymanga.com/*',
        '*://*.jmcomic.me/*',
      ])
    })

    it('supports direct IPv4 hostnames and localhost without wildcard subdomain syntax', () => {
      const patterns = buildUrlPatterns(['127.0.0.1:8000', '192.168.1.10', 'localhost'])
      expect(patterns).toEqual(['*://127.0.0.1/*', '*://192.168.1.10/*', '*://localhost/*'])
    })

    it('deduplicates domains and drops invalid entries', () => {
      const patterns = buildUrlPatterns(['18comic.vip', '18comic.vip', '', '   '])
      expect(patterns).toEqual(['*://*.18comic.vip/*'])
    })

    it('aligns Punycode TLD support and rejects numeric TLDs consistently with isValidDomain', () => {
      expect(isValidDomain('foo.xn--p1ai')).toBe(true)
      expect(isValidDomain('manga.xn--fiqs8s')).toBe(true)
      expect(isValidDomain('foo.123')).toBe(false)
      expect(isValidDomain('foo.xn--a')).toBe(false)

      expect(
        buildUrlPatterns(['foo.xn--p1ai', 'manga.xn--fiqs8s', 'foo.123', 'foo.xn--a']),
      ).toEqual(['*://*.foo.xn--p1ai/*', '*://*.manga.xn--fiqs8s/*'])
    })
  })

  describe('extension constants & domain tools', () => {
    it('provides valid BUILTIN_PROVIDERS with expected domains and badges', () => {
      expect(BUILTIN_PROVIDERS.length).toBe(3)
      const jm = BUILTIN_PROVIDERS.find(
        (p: { source: string; badge: string; domains: string[] }) => p.source === 'jm',
      )
      expect(jm?.badge).toBe('JM')
      expect(jm?.domains).toContain('18comic.vip')
      expect(DEFAULT_DOMAINS.length).toBe(11)
    })

    it('sanitizes messy domain inputs correctly (including query strings and hash anchors)', () => {
      expect(sanitizeDomain('https://comic18j-mirror.xyz/album/123')).toBe('comic18j-mirror.xyz')
      expect(sanitizeDomain('  http://MANHUAPICA.COM:443/  ')).toBe('manhuapica.com')
      expect(sanitizeDomain('*.mangacopy.com')).toBe('mangacopy.com')
      expect(sanitizeDomain('comic18.vip?source=share&utm=test')).toBe('comic18.vip')
      expect(sanitizeDomain('manhuapica.com#heading-1')).toBe('manhuapica.com')
      expect(sanitizeDomain('')).toBe('')
    })

    it('validates domain strings accurately', () => {
      expect(isValidDomain('comic18j-mirror.xyz')).toBe(true)
      expect(isValidDomain('192.168.1.100')).toBe(true)
      expect(isValidDomain('localhost')).toBe(true)
      expect(isValidDomain('invalid..domain')).toBe(false)
      expect(isValidDomain('not a domain')).toBe(false)
      expect(isValidDomain('')).toBe(false)
    })
  })

  describe('provider-bound custom domains & global uniqueness', () => {
    it('creates an empty custom domains dictionary for all builtin providers', () => {
      const empty = createEmptyCustomDomainsMap()
      expect(empty).toEqual({
        jm: [],
        picacg: [],
        copymanga: [],
      })
    })

    it('guesses provider heuristically from domain features', () => {
      expect(guessProviderFromDomain('comic18j-mirror.xyz')).toBe('jm')
      expect(guessProviderFromDomain('jmcomic-zzz.org')).toBe('jm')
      expect(guessProviderFromDomain('https://manhuapica.com/comic/123')).toBe('picacg')
      expect(guessProviderFromDomain('mangacopy.tv')).toBe('copymanga')
      expect(guessProviderFromDomain('copy4000.net')).toBe('copymanga')
      expect(guessProviderFromDomain('unknown-site.org')).toBeNull()
    })

    it('enforces global uniqueness and correctly finds domain owners', () => {
      const customMap = {
        jm: ['custom-jm.org'],
        picacg: ['custom-pica.com'],
        copymanga: ['custom-copy.tv'],
      }

      // 1. 系统内置域名 (精确匹配)
      const builtinOwner = findDomainOwner('18comic.vip', customMap)
      expect(builtinOwner).toEqual({
        source: 'jm',
        name: '禁漫天堂',
        badge: 'JM',
        isBuiltin: true,
        conflictType: 'exact',
        conflictDomain: '18comic.vip',
      })

      // 2. 自定义域名 (精确匹配)
      const customOwner = findDomainOwner('custom-copy.tv', customMap)
      expect(customOwner).toEqual({
        source: 'copymanga',
        name: '拷贝漫画',
        badge: '拷贝',
        isBuiltin: false,
        conflictType: 'exact',
        conflictDomain: 'custom-copy.tv',
      })

      // 3. 子域名重叠冲突拦截
      const subOwner = findDomainOwner('sub.18comic.vip', customMap)
      expect(subOwner).toEqual({
        source: 'jm',
        name: '禁漫天堂',
        badge: 'JM',
        isBuiltin: true,
        conflictType: 'subdomain',
        conflictDomain: '18comic.vip',
      })

      // 4. 父域名重叠冲突拦截
      const parentOwner = findDomainOwner('custom-jm.org', {
        ...customMap,
        jm: ['sub.custom-jm.org'],
      })
      expect(parentOwner?.conflictType).toBe('parent')

      // 5. 未被占用的全新域名
      expect(findDomainOwner('brand-new-domain.com', customMap)).toBeNull()
    })

    it('migrates legacy flat domain array to provider map without duplicates', () => {
      const legacy = [
        '18comic.vip', // 与系统内置重复，应被过滤
        'comic18j-mirror.xyz', // 归入 jm
        'pica-share.net', // 归入 picacg
        'copymanga-mirror.org', // 归入 copymanga
        'general-mirror.com', // 启发式无法确定时保守归入 jm
        'comic18j-mirror.xyz', // 重复项，应去重
      ]

      const migrated = migrateCustomDomains(legacy)
      expect(migrated.jm).toContain('comic18j-mirror.xyz')
      expect(migrated.jm).toContain('general-mirror.com')
      expect(migrated.jm).not.toContain('18comic.vip')
      expect(migrated.picacg).toEqual(['pica-share.net'])
      expect(migrated.copymanga).toEqual(['copymanga-mirror.org'])
      expect(migrated.jm?.filter((d) => d === 'comic18j-mirror.xyz').length).toBe(1)
    })

    it('matches domain and subdomains to the exact owning provider', () => {
      const customMap = {
        jm: ['custom-jm.org'],
        picacg: ['custom-pica.com'],
        copymanga: ['custom-copy.tv'],
      }

      const matchBuiltin = matchDomainToProvider('sub.18comic.vip', customMap)
      expect(matchBuiltin?.source).toBe('jm')

      const matchCustom = matchDomainToProvider('reader.custom-copy.tv', customMap)
      expect(matchCustom?.source).toBe('copymanga')

      const matchNone = matchDomainToProvider('example.com', customMap)
      expect(matchNone).toBeNull()
    })

    it('retrieves all configured domains deduplicated', () => {
      const customMap = {
        jm: ['custom-jm.org', '18comic.vip'], // 包含一个与内置重复的
        picacg: ['custom-pica.com'],
        copymanga: [],
      }

      const all = getAllConfiguredDomains(customMap)
      expect(all).toContain('18comic.vip')
      expect(all).toContain('custom-jm.org')
      expect(all).toContain('custom-pica.com')
      // 确认无重复项
      expect(new Set(all).size).toBe(all.length)
    })
  })

  describe('source-hint locked resolution in resolveComicInfo', () => {
    it('resolves CopyManga even when slug is a 24-char hex string when sourceHint is copymanga', () => {
      // 拷贝漫画的 slug 碰巧是 24 位十六进制，在未指定 sourceHint 时易被误认为哔咔
      const hexSlugUrl = 'https://custom-copy.tv/comic/5ebe89bf89196b0559e21bf4'

      const defaultResolution = resolveComicInfo(hexSlugUrl)
      expect(defaultResolution?.source).toBe('picacg')

      // 在绑定 copymanga 图源上下文后，严格解析为 copymanga，杜绝跨源误判
      const lockedResolution = resolveComicInfo(hexSlugUrl, 'copymanga')
      expect(lockedResolution).toEqual({
        source: 'copymanga',
        id: '5ebe89bf89196b0559e21bf4',
        name: '拷贝漫画',
      })
    })

    it('rejects invalid path for the locked provider without cross-source fallback', () => {
      const copyUrl = 'https://custom-jm.org/comic/chainsaw-man'
      // 即使路径符合拷贝漫画，如果当前锁定为 jm 图源，绝不返回拷贝结果
      const res = resolveComicInfo(copyUrl, 'jm')
      expect(res).toBeNull()
    })
  })

  describe('context-aware icon click & site navigation', () => {
    describe('detectComicFromTab', () => {
      it('detects comic info on an active tab with a valid comic URL', async () => {
        const tab = { id: 1, url: 'https://18comic.vip/album/123456' }
        const res = await detectComicFromTab(tab)
        expect(res?.comic).toEqual({
          source: 'jm',
          id: '123456',
          name: '禁漫天堂',
        })
      })

      it('supports subdomains of supported providers', async () => {
        const tab = { id: 1, url: 'https://m.18comic.vip/album/123456' }
        const res = await detectComicFromTab(tab)
        expect(res?.comic).toEqual({
          source: 'jm',
          id: '123456',
          name: '禁漫天堂',
        })
      })

      it('returns null when tab URL is not a comic page', async () => {
        const tab = { id: 2, url: 'https://google.com/search' }
        const res = await detectComicFromTab(tab)
        expect(res).toBeNull()
      })

      it('rejects Paper Room self-origin URLs to prevent misidentifying own route as CopyManga', async () => {
        const tab = { id: 3, url: 'http://localhost:8000/comic/jm/123456' }
        const res = await detectComicFromTab(tab, { serverUrl: 'http://localhost:8000' })
        expect(res).toBeNull()
      })

      it('rejects unrelated sites with /comic/ or /album/ in path/hash', async () => {
        const tabGithub = { id: 4, url: 'https://github.com/comic/some-repo' }
        expect(await detectComicFromTab(tabGithub)).toBeNull()

        const tabMusic = { id: 5, url: 'https://music.163.com/#/album/12345' }
        expect(await detectComicFromTab(tabMusic)).toBeNull()
      })

      it('detects comic info from pendingUrl when tab is still navigating', async () => {
        const tab = { id: 10, pendingUrl: 'https://mangacopy.com/comic/dandadan' }
        const res = await detectComicFromTab(tab)
        expect(res?.comic).toEqual({
          source: 'copymanga',
          id: 'dandadan',
          name: '拷贝漫画',
        })
      })

      it('detects comic info with hash-based single page app routing on allowed custom domains', async () => {
        const tab = { id: 11, url: 'https://mirror.org/#/comic/chainsaw-man' }
        const res = await detectComicFromTab(tab, {
          customDomains: { copymanga: ['mirror.org'] },
        })
        expect(res?.comic).toEqual({
          source: 'copymanga',
          id: 'chainsaw-man',
          name: '拷贝漫画',
        })
      })

      it('accurately resolves comic source based on domain binding without heuristic confusion', async () => {
        const customDomains = {
          jm: ['jm-custom.org'],
          picacg: [],
          copymanga: ['copy-custom.tv'],
        }

        // On CopyManga custom domain with hex slug: should resolve as CopyManga
        const tabCopy = {
          id: 12,
          url: 'https://copy-custom.tv/comic/5ebe89bf89196b0559e21bf4',
        }
        const resCopy = await detectComicFromTab(tabCopy, { customDomains })
        expect(resCopy?.comic).toEqual({
          source: 'copymanga',
          id: '5ebe89bf89196b0559e21bf4',
          name: '拷贝漫画',
        })

        // On JM custom domain: should resolve as JM
        const tabJm = {
          id: 13,
          url: 'https://jm-custom.org/album/998877',
        }
        const resJm = await detectComicFromTab(tabJm, { customDomains })
        expect(resJm?.comic).toEqual({
          source: 'jm',
          id: '998877',
          name: '禁漫天堂',
        })
      })

      it('returns null when tab or url is invalid', async () => {
        expect(await detectComicFromTab(null)).toBeNull()
        expect(await detectComicFromTab({ id: 3, url: 'javascript:alert(1)' })).toBeNull()
      })
    })
  })

  describe('manifest.json & Chrome 139+ static hygiene', () => {
    it('declares minimum_chrome_version 139, localhost-only host_permissions, and optional_host_permissions', () => {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(extensionDir, 'manifest.json'), 'utf-8'),
      ) as {
        manifest_version: number
        minimum_chrome_version: string
        permissions: string[]
        host_permissions: string[]
        optional_host_permissions: string[]
      }

      expect(manifest.manifest_version).toBe(3)
      expect(manifest.minimum_chrome_version).toBe('139')
      expect(manifest.host_permissions).toEqual(['http://localhost/*', 'http://127.0.0.1/*'])
      expect(manifest.optional_host_permissions).toEqual(['http://*/*', 'https://*/*'])
      expect(manifest.permissions).not.toContain('tabs')
    })

    it('computes optional host origin patterns accurately for localhost vs remote origins', () => {
      expect(getOptionalOriginPattern('http://localhost:8000')).toBeNull()
      expect(getOptionalOriginPattern('http://127.0.0.1:8000/api')).toBeNull()
      expect(getOptionalOriginPattern('https://localhost:8443')).toBe('https://localhost:8443/*')
      expect(getOptionalOriginPattern('http://192.168.1.10:8000/library')).toBe(
        'http://192.168.1.10:8000/*',
      )
      expect(getOptionalOriginPattern('https://paper.example.com')).toBe(
        'https://paper.example.com/*',
      )
      expect(getOptionalOriginPattern('javascript:alert(1)')).toBeNull()
      expect(getOptionalOriginPattern('')).toBeNull()
    })

    it('eliminates innerHTML, window.onbeforeunload, new URL, and Math.random in extension runtime code', () => {
      const optionsJs = fs.readFileSync(path.join(extensionDir, 'options.js'), 'utf-8')
      const swJs = fs.readFileSync(path.join(extensionDir, 'service-worker.js'), 'utf-8')
      const optionsHtml = fs.readFileSync(path.join(extensionDir, 'options.html'), 'utf-8')

      expect(optionsJs).not.toMatch(/\.innerHTML\b/)
      expect(optionsJs).not.toContain('onbeforeunload')
      expect(optionsJs).not.toContain('new URL(')
      expect(swJs).not.toContain('new URL(')
      expect(swJs).not.toContain('Math.random(')

      expect(optionsHtml).toContain('color-scheme: light dark;')
      expect(optionsHtml).toContain('min-height: 100dvh;')
      expect(optionsHtml).toContain('min-width: min(480px, 100%);')
      expect(optionsHtml).toContain('oklch(')
      expect(optionsHtml).toContain('color-mix(in oklab')
      expect(optionsHtml).toContain('aria-label="分流域名"')
      expect(optionsHtml).toContain('role="switch"')
      expect(optionsHtml).toContain('inputmode="url"')
      expect(optionsHtml).toContain('COMIC_SHELF_SECRET')
      expect(optionsHtml).not.toContain('AUTH_SECRET')
      expect(optionsHtml).not.toMatch(/<input\b[^>]*\s+switch(?:\s|>|\/)/i)
      expect(optionsHtml).not.toContain('label .tag-badge')
      expect(optionsHtml).not.toContain('--shadow-1')
      expect(optionsHtml).not.toContain('--radius-3')
      expect(optionsHtml).not.toContain('--duration-3')
      expect(optionsHtml).not.toContain('role="main"')
      expect(optionsHtml).not.toContain('style="display: none"')
      expect(optionsHtml).not.toContain('visibility: hidden')
      expect(optionsHtml).not.toContain('outline: none')
    })
  })

  describe('service-worker MV3 lifecycle, timers & permissions hardening', () => {
    const originalFetch = globalThis.fetch

    afterEach(() => {
      setGlobalChrome(undefined)
      globalThis.fetch = originalFetch
      vi.useRealTimers()
      vi.restoreAllMocks()
    })

    it('serializes concurrent registerContextMenu calls without duplicate ID collisions', async () => {
      const { chrome } = createChromeMock()
      setGlobalChrome(chrome)

      const createdIds = new Set<string>()
      const opOrder: string[] = []
      let duplicateErrors = 0

      chrome.contextMenus.removeAll.mockImplementation(async () => {
        opOrder.push('removeAll:start')
        await new Promise((resolve) => setTimeout(resolve, 10))
        createdIds.clear()
        opOrder.push('removeAll:end')
      })

      chrome.contextMenus.create.mockImplementation((props: { id: string }, cb?: () => void) => {
        opOrder.push('create')
        if (createdIds.has(props.id)) {
          duplicateErrors++
          chrome.runtime.lastError = {
            message: `Cannot create item with duplicate id ${props.id}`,
          }
        } else {
          createdIds.add(props.id)
          chrome.runtime.lastError = null
        }
        cb?.()
        chrome.runtime.lastError = null
        return props.id
      })

      await Promise.all([registerContextMenu(), registerContextMenu(), registerContextMenu()])

      expect(duplicateErrors).toBe(0)
      expect(chrome.contextMenus.removeAll).toHaveBeenCalledTimes(3)
      expect(chrome.contextMenus.create).toHaveBeenCalledTimes(3)
      expect(opOrder).toEqual([
        'removeAll:start',
        'removeAll:end',
        'create',
        'removeAll:start',
        'removeAll:end',
        'create',
        'removeAll:start',
        'removeAll:end',
        'create',
      ])
    })

    it('checks runtime.lastError on both primary and fallback contextMenus.create calls', async () => {
      const { chrome } = createChromeMock({ customDomains: { jm: ['custom-jm.org'] } })
      setGlobalChrome(chrome)
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      let attempt = 0
      chrome.contextMenus.create.mockImplementation(
        (_props: { id: string; documentUrlPatterns?: string[] }, cb?: () => void) => {
          attempt++
          chrome.runtime.lastError = {
            message: attempt === 1 ? 'Invalid custom pattern' : 'Fallback also failed',
          }
          cb?.()
          chrome.runtime.lastError = null
          return 'paper-room-import-item'
        },
      )

      await expect(registerContextMenu()).resolves.toBeUndefined()
      expect(chrome.contextMenus.create).toHaveBeenCalledTimes(2)
      expect(warnSpy).toHaveBeenCalledTimes(2)
      const fallbackProps = chrome.contextMenus.create.mock.calls[1]?.[0] as {
        documentUrlPatterns: string[]
      }
      expect(fallbackProps.documentUrlPatterns).toEqual(buildUrlPatterns(DEFAULT_DOMAINS))
    })

    it('keeps in-flight loading badge when autoClearMs is 0 and clears final badge after 4s', async () => {
      vi.useFakeTimers()
      const { chrome } = createChromeMock()
      setGlobalChrome(chrome)

      await setBadge('...', '#766e62', { autoClearMs: 0 })
      await vi.advanceTimersByTimeAsync(10_000)

      expect(chrome.action.setBadgeText).toHaveBeenCalledExactlyOnceWith({ text: '...' })

      await setBadge('✓', '#3f6d4e')
      await vi.advanceTimersByTimeAsync(3999)
      expect(chrome.action.setBadgeText).toHaveBeenCalledTimes(2)

      await vi.advanceTimersByTimeAsync(1)
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '' })
    })

    it('clears fetch timeout in finally on network rejection and detects AbortError timeouts', async () => {
      const { chrome } = createChromeMock()
      setGlobalChrome(chrome)

      const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
      globalThis.fetch = vi.fn<FetchFn>().mockRejectedValue(new TypeError('Failed to fetch'))

      const netRes = await importComic({ source: 'jm', id: '20001', name: '禁漫天堂' })
      expect(netRes).toEqual({ ok: false })
      expect(clearTimeoutSpy).toHaveBeenCalled()
      expect(chrome.notifications.create).toHaveBeenCalledTimes(1)
      const netNotif = chrome.notifications.create.mock.calls[0]?.[1] as { message: string }
      expect(netNotif.message).toContain('无法连接到纸间服务')

      clearTimeoutSpy.mockClear()
      chrome.notifications.create.mockClear()
      const abortErr = new DOMException('The operation was aborted', 'AbortError')
      globalThis.fetch = vi.fn<FetchFn>().mockRejectedValue(abortErr)

      const timeoutRes = await importComic({ source: 'jm', id: '20002', name: '禁漫天堂' })
      expect(timeoutRes).toEqual({ ok: false })
      expect(clearTimeoutSpy).toHaveBeenCalled()
      const timeoutNotif = chrome.notifications.create.mock.calls[0]?.[1] as { message: string }
      expect(timeoutNotif.message).toContain('请求超时（60s）')
    })

    it('blocks importComic upfront when serverUrl fails isSafeUrl', async () => {
      const { chrome } = createChromeMock({ serverUrl: 'javascript:alert(1)' })
      setGlobalChrome(chrome)
      const fetchMock = vi.fn<FetchFn>()
      globalThis.fetch = fetchMock

      const res = await importComic({ source: 'jm', id: '30001', name: '禁漫天堂' })
      expect(res).toEqual({ ok: false })
      expect(fetchMock).not.toHaveBeenCalled()
      expect(chrome.action.setBadgeText).toHaveBeenCalledExactlyOnceWith({ text: 'ERR' })
      expect(chrome.runtime.openOptionsPage).toHaveBeenCalledTimes(1)
      expect(chrome.notifications.create).toHaveBeenCalledTimes(1)
    })

    it('notifies and opens options page when non-localhost optional host permission is missing', async () => {
      const { chrome } = createChromeMock({ serverUrl: 'https://nas.example.com:8443' })
      chrome.permissions.contains.mockResolvedValue(false)
      setGlobalChrome(chrome)
      const fetchMock = vi.fn<FetchFn>()
      globalThis.fetch = fetchMock

      const res = await importComic({ source: 'jm', id: '30002', name: '禁漫天堂' })
      expect(res).toEqual({ ok: false })
      expect(chrome.permissions.contains).toHaveBeenCalledExactlyOnceWith({
        origins: ['https://nas.example.com:8443/*'],
      })
      expect(fetchMock).not.toHaveBeenCalled()
      expect(chrome.action.setBadgeText).toHaveBeenCalledExactlyOnceWith({ text: 'PERM' })
      expect(chrome.runtime.openOptionsPage).toHaveBeenCalledTimes(1)
      const notif = chrome.notifications.create.mock.calls[0]?.[1] as { title: string }
      expect(notif.title).toContain('缺少远程服务访问权限')
    })

    it('keeps loading badge alive during slow (>4s) imports and sets final badge upon success', async () => {
      vi.useFakeTimers()
      const { chrome } = createChromeMock({ serverUrl: 'http://localhost:8000' })
      setGlobalChrome(chrome)

      let resolveFetch!: (resp: Response) => void
      globalThis.fetch = vi.fn<FetchFn>().mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve
          }),
      )

      const pending = importComic({ source: 'jm', id: '30003', name: '禁漫天堂' })
      await flushMicrotasks()

      // Loading badge set without auto-clear
      expect(chrome.action.setBadgeText).toHaveBeenCalledExactlyOnceWith({ text: '...' })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(chrome.action.setBadgeText).toHaveBeenCalledTimes(1)

      resolveFetch(
        new Response(JSON.stringify({ from_cache: false, meta: { title: '测试漫画' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      const res = await pending
      expect(res).toEqual({
        ok: true,
        detailUrl: 'http://localhost:8000/comic/jm/30003',
        fromCache: false,
      })
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '✓' })
      // Localhost static host permission does not need permissions.contains
      expect(chrome.permissions.contains).not.toHaveBeenCalled()
    })

    it('runs ensureMigratedStorage strictly before registerContextMenu inside onInstalled', async () => {
      const callOrder: string[] = []
      const { chrome } = createChromeMock({
        customDomains: ['comic18j-mirror.xyz'],
      })
      chrome.storage.local.set.mockImplementation(async () => {
        callOrder.push('storage.set')
      })
      chrome.contextMenus.removeAll.mockImplementation(async () => {
        callOrder.push('contextMenus.removeAll')
      })
      setGlobalChrome(chrome)

      vi.resetModules()
      await import('../../extension/service-worker.js')

      const onInstalledHandler = chrome.runtime.onInstalled.addListener.mock.calls[0]?.[0] as
        | (() => Promise<void>)
        | undefined
      expect(typeof onInstalledHandler).toBe('function')
      await onInstalledHandler?.()

      expect(callOrder.indexOf('storage.set')).toBe(0)
      expect(callOrder.indexOf('contextMenus.removeAll')).toBe(1)
    })

    it('recovers registerContextMenu queue after a rejection and lets onStartup finish pruneStaleNotifications', async () => {
      const staleTs = Date.now() - 25 * 60 * 60 * 1000
      const { chrome, store } = createChromeMock({
        notif_stale_item: { url: 'http://localhost:8000/comic/jm/1', createdAt: staleTs },
      })
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      chrome.contextMenus.removeAll.mockRejectedValueOnce(new Error('Transient removeAll failure'))
      setGlobalChrome(chrome)

      vi.resetModules()
      const freshSw = await import('../../extension/service-worker.js')

      const onStartupHandler = chrome.runtime.onStartup.addListener.mock.calls[0]?.[0] as
        | (() => Promise<void>)
        | undefined
      expect(typeof onStartupHandler).toBe('function')

      // Must resolve cleanly despite removeAll rejecting, and still prune stale notifications
      await expect(onStartupHandler?.()).resolves.toBeUndefined()
      expect(warnSpy).toHaveBeenCalled()
      expect('notif_stale_item' in store).toBe(false)

      // Subsequent registerContextMenu call recovers without a poisoned queue
      await expect(freshSw.registerContextMenu()).resolves.toBeUndefined()
      expect(chrome.contextMenus.create).toHaveBeenCalledTimes(1)
    })

    it('upgrades in-flight silent import when user explicitly re-triggers so loading badge clears on finish', async () => {
      vi.useFakeTimers()
      const { chrome } = createChromeMock({ serverUrl: 'http://localhost:8000' })
      setGlobalChrome(chrome)

      let resolveFetch!: (resp: Response) => void
      globalThis.fetch = vi.fn<FetchFn>().mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve
          }),
      )

      const comic = { source: 'copymanga', id: 'dandadan', name: '拷贝漫画' }
      const silentFlight = importComic(comic, { openTab: false, silent: true })
      await flushMicrotasks()
      expect(chrome.action.setBadgeText).not.toHaveBeenCalled()

      // Duplicate explicit right-click while silent import is still in flight
      const dupRes = await importComic(comic, { openTab: false, silent: false })
      expect(dupRes).toEqual({ ok: false })
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '...' })

      // Even after 10s while still in flight, badge stays '...'
      await vi.advanceTimersByTimeAsync(10_000)
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '...' })

      // Once silent flight completes, it must replace '...' with final badge and auto-clear after 4s
      resolveFetch(
        new Response(
          JSON.stringify({
            from_cache: false,
            meta: { title: '胆大党', source_id: 'slug/with?query#hash' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      const res = await silentFlight
      expect(res).toEqual({
        ok: true,
        detailUrl: 'http://localhost:8000/comic/copymanga/slug%2Fwith%3Fquery%23hash',
        fromCache: false,
      })
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '✓' })

      await vi.advanceTimersByTimeAsync(4000)
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '' })
    })
  })

  describe('options.js MV3 & modern web behavior', () => {
    const originalFetch = globalThis.fetch
    let ac: AbortController

    beforeEach(() => {
      ac = new AbortController()
      document.body.innerHTML = loadOptionsBodyHtml()
    })

    afterEach(() => {
      ac.abort()
      document.body.innerHTML = ''
      setGlobalChrome(undefined)
      globalThis.fetch = originalFetch
      vi.restoreAllMocks()
    })

    it('renders provider cards cleanly without innerHTML and uses native hidden toggles', async () => {
      const { chrome } = createChromeMock({
        customDomains: { jm: ['custom-jm.org'], picacg: [], copymanga: [] },
      })
      setGlobalChrome(chrome)

      await initOptionsPage({ signal: ac.signal })

      const cards = document.querySelectorAll('.provider-card')
      expect(cards.length).toBe(3)
      const resetBtn = document.getElementById('resetBtn') as HTMLButtonElement
      const dirtyIndicator = document.getElementById('dirtyIndicator') as HTMLElement
      expect(resetBtn.hidden).toBe(true)
      expect(dirtyIndicator.hidden).toBe(true)

      const svgs = Array.from(document.querySelectorAll('svg'))
      expect(svgs.length).toBeGreaterThan(0)
      expect(svgs.every((svg) => svg.getAttribute('aria-hidden') === 'true')).toBe(true)
    })

    it('guards domainInput Enter key against IME composition events', async () => {
      const { chrome } = createChromeMock()
      setGlobalChrome(chrome)
      await initOptionsPage({ signal: ac.signal })

      const domainInput = document.getElementById('domainInput') as HTMLInputElement
      domainInput.value = 'ime-mirror.xyz'

      // 1. isComposing === true should NOT submit
      domainInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
      )
      expect(domainInput.value).toBe('ime-mirror.xyz')
      expect(document.querySelectorAll('.domain-chip').length).toBe(0)

      // 2. keyCode === 229 (legacy IME marker) should NOT submit
      const ime229Event = new KeyboardEvent('keydown', {
        key: 'Enter',
        isComposing: false,
        bubbles: true,
      })
      Object.defineProperty(ime229Event, 'keyCode', { value: 229 })
      domainInput.dispatchEvent(ime229Event)
      expect(domainInput.value).toBe('ime-mirror.xyz')
      expect(document.querySelectorAll('.domain-chip').length).toBe(0)

      // 3. Normal Enter submits domain and reveals native hidden controls
      domainInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', isComposing: false, bubbles: true }),
      )
      expect(domainInput.value).toBe('')
      expect(document.querySelectorAll('.domain-chip').length).toBe(1)
      expect((document.getElementById('resetBtn') as HTMLButtonElement).hidden).toBe(false)
      expect((document.getElementById('dirtyIndicator') as HTMLElement).hidden).toBe(false)
    })

    it('rolls back notification checkbox when chrome.storage.local.set rejects', async () => {
      const { chrome } = createChromeMock({ enableNotifications: true })
      chrome.storage.local.set.mockRejectedValueOnce(new Error('Storage quota exceeded'))
      setGlobalChrome(chrome)
      await initOptionsPage({ signal: ac.signal })

      const toggle = document.getElementById('enableNotifications') as HTMLInputElement
      const statusBox = document.getElementById('statusBox') as HTMLElement
      expect(toggle.checked).toBe(true)

      toggle.checked = false
      toggle.dispatchEvent(new Event('change'))
      await flushMicrotasks()

      expect(toggle.checked).toBe(true)
      expect(statusBox.classList.contains('error')).toBe(true)
      expect((document.getElementById('dirtyIndicator') as HTMLElement).hidden).toBe(true)
    })

    it('requests optional host permission synchronously before any await on save click & Ctrl+S and handles denial gracefully', async () => {
      const { chrome } = createChromeMock()
      let resolvePerm!: (granted: boolean) => void
      chrome.permissions.request.mockImplementation(
        () =>
          new Promise<boolean>((resolve) => {
            resolvePerm = resolve
          }),
      )
      setGlobalChrome(chrome)
      await initOptionsPage({ signal: ac.signal })

      const serverUrlInput = document.getElementById('serverUrl') as HTMLInputElement
      const saveBtn = document.getElementById('saveBtn') as HTMLButtonElement
      const statusBox = document.getElementById('statusBox') as HTMLElement
      const statusText = document.getElementById('statusText') as HTMLElement

      serverUrlInput.value = 'https://nas.example.com:8443'
      serverUrlInput.dispatchEvent(new Event('input'))

      // Save click: chrome.permissions.request MUST be called synchronously before any await
      saveBtn.click()
      expect(chrome.permissions.request).toHaveBeenCalledExactlyOnceWith({
        origins: ['https://nas.example.com:8443/*'],
      })

      resolvePerm(false)
      await flushMicrotasks()

      expect(chrome.storage.local.set).not.toHaveBeenCalled()
      expect(statusBox.classList.contains('error')).toBe(true)
      expect(statusText.textContent).toContain('https://nas.example.com:8443/*')
      expect((document.getElementById('dirtyIndicator') as HTMLElement).hidden).toBe(false)

      // Ctrl+S shortcut: also invokes permissions.request synchronously before any await
      chrome.permissions.request.mockClear()
      chrome.permissions.request.mockResolvedValue(true)
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }),
      )
      expect(chrome.permissions.request).toHaveBeenCalledExactlyOnceWith({
        origins: ['https://nas.example.com:8443/*'],
      })

      await flushMicrotasks()
      expect(chrome.storage.local.set).toHaveBeenCalledTimes(1)
      expect(statusBox.classList.contains('success')).toBe(true)
      expect((document.getElementById('dirtyIndicator') as HTMLElement).hidden).toBe(true)
    })

    it('requests optional host permission synchronously in testBtn and cleans up fetch timer in finally', async () => {
      const { chrome } = createChromeMock()
      chrome.permissions.request.mockResolvedValueOnce(false)
      setGlobalChrome(chrome)
      await initOptionsPage({ signal: ac.signal })

      const serverUrlInput = document.getElementById('serverUrl') as HTMLInputElement
      const testBtn = document.getElementById('testBtn') as HTMLButtonElement
      const testBtnIcon = document.getElementById('testBtnIcon') as HTMLElement
      const testBtnSpinner = document.getElementById('testBtnSpinner') as HTMLElement
      const statusBox = document.getElementById('statusBox') as HTMLElement

      const fetchMock = vi.fn<FetchFn>().mockRejectedValue(new TypeError('Network unreachable'))
      globalThis.fetch = fetchMock

      serverUrlInput.value = 'http://192.168.1.50:8000'
      testBtn.click()

      // Synchronous gesture check before awaiting anything
      expect(chrome.permissions.request).toHaveBeenCalledExactlyOnceWith({
        origins: ['http://192.168.1.50:8000/*'],
      })
      await flushMicrotasks()

      expect(fetchMock).not.toHaveBeenCalled()
      expect(testBtnIcon.hidden).toBe(false)
      expect(testBtnSpinner.hidden).toBe(true)
      expect(statusBox.classList.contains('error')).toBe(true)

      // Now grant permission and simulate network rejection -> clearTimeout must still run in finally
      const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
      chrome.permissions.request.mockResolvedValueOnce(true)
      testBtn.click()
      await flushMicrotasks()

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(clearTimeoutSpy).toHaveBeenCalled()
      expect(testBtnIcon.hidden).toBe(false)
      expect(testBtnSpinner.hidden).toBe(true)
    })

    it('attaches beforeunload dynamically only while dirty and removes it on reset', async () => {
      const { chrome } = createChromeMock()
      setGlobalChrome(chrome)
      const addSpy = vi.spyOn(window, 'addEventListener')
      const removeSpy = vi.spyOn(window, 'removeEventListener')

      await initOptionsPage({ signal: ac.signal })

      const beforeUnloadAdds = () =>
        addSpy.mock.calls.filter(([eventName]) => eventName === 'beforeunload')
      const beforeUnloadRemoves = () =>
        removeSpy.mock.calls.filter(([eventName]) => eventName === 'beforeunload')

      expect(beforeUnloadAdds().length).toBe(0)

      const tokenInput = document.getElementById('token') as HTMLInputElement
      tokenInput.value = 'secret-token'
      tokenInput.dispatchEvent(new Event('input'))
      expect(beforeUnloadAdds().length).toBe(1)

      const resetBtn = document.getElementById('resetBtn') as HTMLButtonElement
      resetBtn.click()
      expect(beforeUnloadRemoves().length).toBe(1)
      expect(beforeUnloadRemoves()[0]?.[1]).toBe(beforeUnloadAdds()[0]?.[1])
    })

    it('validates server URL schemes case-insensitively and blocks unsafe schemes, credentials, query, and hash', () => {
      // Case-insensitive HTTPS preserved (never downgraded to http://https...)
      expect(validateServerUrl('HTTPS://nas.example.com:8443/')).toEqual({
        ok: true,
        url: 'https://nas.example.com:8443',
      })
      // Schemeless local/loopback/intranet/RFC1918 -> http://
      expect(validateServerUrl('localhost:8000')).toEqual({
        ok: true,
        url: 'http://localhost:8000',
      })
      expect(validateServerUrl('127.0.0.2:8000')).toEqual({
        ok: true,
        url: 'http://127.0.0.2:8000',
      })
      expect(validateServerUrl('http-nas.local:8000')).toEqual({
        ok: true,
        url: 'http://http-nas.local:8000',
      })
      expect(validateServerUrl('nas:8000')).toEqual({
        ok: true,
        url: 'http://nas:8000',
      })
      expect(validateServerUrl('10.0.0.5:8000')).toEqual({
        ok: true,
        url: 'http://10.0.0.5:8000',
      })
      expect(validateServerUrl('172.16.0.1:8000')).toEqual({
        ok: true,
        url: 'http://172.16.0.1:8000',
      })
      expect(validateServerUrl('172.31.255.254:8000')).toEqual({
        ok: true,
        url: 'http://172.31.255.254:8000',
      })
      expect(validateServerUrl('192.168.1.10:8000/')).toEqual({
        ok: true,
        url: 'http://192.168.1.10:8000',
      })
      expect(validateServerUrl('[::1]:8000')).toEqual({
        ok: true,
        url: 'http://[::1]:8000',
      })

      // Schemeless public domains & public IPv4 -> https://
      expect(validateServerUrl('comic.myvps.com')).toEqual({
        ok: true,
        url: 'https://comic.myvps.com',
      })
      expect(validateServerUrl('comic.myvps.com:8443/')).toEqual({
        ok: true,
        url: 'https://comic.myvps.com:8443',
      })
      expect(validateServerUrl('172.32.0.1:8443')).toEqual({
        ok: true,
        url: 'https://172.32.0.1:8443',
      })
      expect(validateServerUrl('203.0.113.10:8443')).toEqual({
        ok: true,
        url: 'https://203.0.113.10:8443',
      })

      expect(isLoopbackHost('localhost')).toBe(true)
      expect(isLoopbackHost('127.255.0.1')).toBe(true)
      expect(isLoopbackHost('[::1]')).toBe(true)
      expect(isLoopbackHost('192.168.1.10')).toBe(false)
      expect(isLocalOrPrivateHost('172.20.1.1')).toBe(true)
      expect(isLocalOrPrivateHost('172.32.1.1')).toBe(false)
      expect(requiresCleartextTokenConfirmation('http://localhost:8000', 'secret')).toBe(false)
      expect(requiresCleartextTokenConfirmation('https://comic.myvps.com', 'secret')).toBe(false)
      expect(requiresCleartextTokenConfirmation('http://192.168.1.10:8000', '')).toBe(false)
      expect(requiresCleartextTokenConfirmation('http://192.168.1.10:8000', 'secret')).toBe(true)
      expect(requiresCleartextTokenConfirmation('http://comic.myvps.com:8000', 'secret')).toBe(true)

      // Non-http(s) schemes rejected rather than rewritten to http://
      for (const badScheme of [
        'ftp://files.example.com',
        'FTP://files.example.com',
        'file:///etc/passwd',
        'javascript:alert(1)',
        'javascript:1234',
        'data:text/html,<h1>hi</h1>',
      ]) {
        expect(validateServerUrl(badScheme)).toEqual({
          ok: false,
          msg: '服务地址必须使用 http:// 或 https:// 协议',
        })
      }

      // Credentials rejected
      expect(validateServerUrl('http://user:pass@localhost:8000').ok).toBe(false)
      expect(validateServerUrl('http://user@localhost:8000').ok).toBe(false)

      // Query & hash rejected
      expect(validateServerUrl('http://localhost:8000/?q=1').ok).toBe(false)
      expect(validateServerUrl('http://localhost:8000/#h').ok).toBe(false)
      expect(validateServerUrl('http://localhost:8000/?').ok).toBe(false)
      expect(validateServerUrl('http://localhost:8000/#').ok).toBe(false)

      // Protocol-relative, leading slash/backslash & malformed http(s) origins rejected
      const invalidUrlMsg = '请输入合法的 URL 地址 (如 http://localhost:8000)'
      for (const malformed of [
        '//evil.example.com',
        'http:localhost:8000',
        '/foo',
        '\\evil.com',
        'http://\\evil.com',
        'https://\\evil.com',
      ]) {
        expect(validateServerUrl(malformed)).toEqual({
          ok: false,
          msg: invalidUrlMsg,
        })
      }
    })

    it('blocks adding own http-* server hostname as a custom provider domain', async () => {
      const { chrome } = createChromeMock({ serverUrl: 'http-nas.local:8000' })
      setGlobalChrome(chrome)
      await initOptionsPage({ signal: ac.signal })

      const domainInput = document.getElementById('domainInput') as HTMLInputElement
      const addDomainBtn = document.getElementById('addDomainBtn') as HTMLButtonElement
      const domainFeedback = document.getElementById('domainFeedback') as HTMLElement

      domainInput.value = 'http-nas.local'
      addDomainBtn.click()
      expect(document.querySelectorAll('.domain-chip').length).toBe(0)
      expect(domainFeedback.textContent).toContain('为当前纸间服务自身地址')

      domainInput.value = 'sub.http-nas.local'
      addDomainBtn.click()
      expect(document.querySelectorAll('.domain-chip').length).toBe(0)
      expect(domainFeedback.textContent).toContain('为当前纸间服务自身地址')
    })

    it('treats legacy string "false" for enableNotifications as disabled and ignores repeated Ctrl+S', async () => {
      const { chrome } = createChromeMock({ enableNotifications: 'false' })
      setGlobalChrome(chrome)
      await initOptionsPage({ signal: ac.signal })

      const toggle = document.getElementById('enableNotifications') as HTMLInputElement
      expect(toggle.checked).toBe(false)

      const repeatEvent = new KeyboardEvent('keydown', {
        key: 's',
        ctrlKey: true,
        repeat: true,
        cancelable: true,
      })
      window.dispatchEvent(repeatEvent)
      await flushMicrotasks()

      expect(repeatEvent.defaultPrevented).toBe(true)
      expect(chrome.storage.local.set).not.toHaveBeenCalled()
    })

    it('restores focus to domainInput when removing the last custom domain chip and blocks parent domain of serverUrl', async () => {
      const { chrome } = createChromeMock({
        serverUrl: 'https://paper.homelab.lan:8443',
        customDomains: { jm: ['only-one.xyz'], picacg: [], copymanga: [] },
      })
      setGlobalChrome(chrome)
      await initOptionsPage({ signal: ac.signal })

      const domainInput = document.getElementById('domainInput') as HTMLInputElement
      const addDomainBtn = document.getElementById('addDomainBtn') as HTMLButtonElement
      const domainFeedback = document.getElementById('domainFeedback') as HTMLElement

      // Parent domain of serverUrl must be blocked
      domainInput.value = 'homelab.lan'
      addDomainBtn.click()
      expect(domainFeedback.textContent).toContain('为当前纸间服务自身地址')

      // Removing the last chip must restore focus to domainInput and drop role="list"
      const removeBtn = document.querySelector('.btn-remove') as HTMLButtonElement
      expect(removeBtn).not.toBeNull()
      removeBtn.click()
      expect(document.activeElement).toBe(domainInput)
      const jmWrap = document.querySelector('[data-source="jm"] .custom-chips-wrap')
      expect(jmWrap?.getAttribute('role')).toBeNull()
    })

    it('sends Authorization Bearer only with redirect:error on authenticated requests and rejects non-Paper-Room JSON', async () => {
      const { chrome } = createChromeMock({
        serverUrl: 'http://localhost:8000',
        token: 'curator-secret',
      })
      setGlobalChrome(chrome)
      await initOptionsPage({ signal: ac.signal })

      const fetchMock = vi.fn<FetchFn>().mockResolvedValueOnce(
        new Response(JSON.stringify({ unrelated: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      globalThis.fetch = fetchMock

      const testBtn = document.getElementById('testBtn') as HTMLButtonElement
      const statusBox = document.getElementById('statusBox') as HTMLElement
      testBtn.click()
      await flushMicrotasks()

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const init = fetchMock.mock.calls[0]?.[1] as RequestInit
      const headers = init.headers as Record<string, string>
      expect(headers.Authorization).toBe('Bearer curator-secret')
      expect(headers['X-Auth-Token']).toBeUndefined()
      expect(init.redirect).toBe('error')
      expect(statusBox.classList.contains('error')).toBe(true)
    })

    it('rejects leading-zero IPv4 in isValidDomain, rejects overlong IDs, blocks credentialed serverUrl in importComic, and guards setBadge races', async () => {
      expect(isValidDomain('010.0.0.1')).toBe(false)
      expect(isValidDomain('127.0.0.01')).toBe(false)
      expect(isValidDomain('127.0.0.1')).toBe(true)

      expect(resolveComicInfo('https://18comic.vip/album/12345678901', 'jm')).toBeNull()
      expect(
        resolveComicInfo('https://manhuapica.com/comic/0123456789abcdef012345678', 'picacg'),
      ).toBeNull()

      const { chrome } = createChromeMock({ serverUrl: 'http://user:pass@localhost:8000' })
      setGlobalChrome(chrome)
      const fetchMock = vi.fn<FetchFn>()
      globalThis.fetch = fetchMock

      const badRes = await importComic({ source: 'jm', id: '40001', name: '禁漫天堂' })
      expect(badRes).toEqual({ ok: false })
      expect(fetchMock).not.toHaveBeenCalled()
      const notifMsg = (chrome.notifications.create.mock.calls[0]?.[1] as { message: string })
        ?.message
      expect(notifMsg).not.toContain('pass')

      // setBadge concurrency race: older call resuming must not overwrite newer call color or clear newer loading badge
      vi.useFakeTimers()
      const { chrome: badgeChrome } = createChromeMock()
      let resolveFirstText!: () => void
      let callIdx = 0
      badgeChrome.action.setBadgeText.mockImplementation(() => {
        callIdx += 1
        if (callIdx === 1) {
          return new Promise<void>((resolve) => {
            resolveFirstText = resolve
          })
        }
        return Promise.resolve()
      })
      setGlobalChrome(badgeChrome)

      const first = setBadge('✓', '#3f6d4e', { autoClearMs: 4000 })
      await setBadge('...', '#766e62', { autoClearMs: 0 })
      resolveFirstText()
      await first

      await vi.advanceTimersByTimeAsync(5000)
      expect(badgeChrome.action.setBadgeBackgroundColor).toHaveBeenCalledExactlyOnceWith({
        color: '#766e62',
      })
      expect(badgeChrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '...' })
      vi.useRealTimers()
    })

    it('clears live-region text on auto-dismiss, revokes stale remote origin permission on serverUrl change, and enforces same-origin notification clicks', async () => {
      vi.useFakeTimers()
      const { chrome } = createChromeMock({ serverUrl: 'https://old-nas.example.com:8443' })
      setGlobalChrome(chrome)
      await initOptionsPage({ signal: ac.signal })

      const serverUrlInput = document.getElementById('serverUrl') as HTMLInputElement
      const saveBtn = document.getElementById('saveBtn') as HTMLButtonElement
      const statusText = document.getElementById('statusText') as HTMLElement

      serverUrlInput.value = 'http://localhost:8000'
      serverUrlInput.dispatchEvent(new Event('input'))
      saveBtn.click()
      await flushMicrotasks()

      expect(chrome.permissions.remove).toHaveBeenCalledExactlyOnceWith({
        origins: ['https://old-nas.example.com:8443/*'],
      })
      expect(statusText.textContent).toContain('配置已保存')

      // After 4s auto-dismiss, live-region text must be cleared so no stale content remains in a11y tree
      await vi.advanceTimersByTimeAsync(4000)
      expect(statusText.textContent).toBe('')
      vi.useRealTimers()

      // Notification clicks must only open URLs matching current serverUrl origin, while always cleaning storage
      const { chrome: swChrome, store } = createChromeMock({
        serverUrl: 'http://localhost:8000',
        notif_evil: { url: 'https://evil.example.com/phish', createdAt: Date.now() },
        notif_ok: { url: 'http://localhost:8000/comic/jm/12345', createdAt: Date.now() },
      })
      setGlobalChrome(swChrome)
      vi.resetModules()
      const freshSw = await import('../../extension/service-worker.js')

      const onNotifClick = swChrome.notifications.onClicked.addListener.mock.calls[0]?.[0] as
        | ((id: string) => Promise<void>)
        | undefined
      expect(typeof onNotifClick).toBe('function')

      await onNotifClick?.('evil')
      expect(swChrome.tabs.create).not.toHaveBeenCalled()
      expect('notif_evil' in store).toBe(false)

      await onNotifClick?.('ok')
      expect(swChrome.tabs.create).toHaveBeenCalledExactlyOnceWith({
        url: 'http://localhost:8000/comic/jm/12345',
      })
      expect('notif_ok' in store).toBe(false)

      // Path-traversal source_id ('..') in import response must fall back to comic.id
      globalThis.fetch = vi.fn<FetchFn>().mockResolvedValueOnce(
        new Response(
          JSON.stringify({ from_cache: false, meta: { title: 'Test', source_id: '..' } }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      )
      const importRes = await freshSw.importComic({ source: 'jm', id: '40009', name: '禁漫天堂' })
      expect(importRes.detailUrl).toBe('http://localhost:8000/comic/jm/40009')
    })

    it('requires explicit user confirmation before transmitting non-empty token over non-loopback http:// in options & service-worker', async () => {
      const { chrome, store } = createChromeMock()
      setGlobalChrome(chrome)
      await initOptionsPage({ signal: ac.signal })

      const serverUrlInput = document.getElementById('serverUrl') as HTMLInputElement
      const tokenInput = document.getElementById('token') as HTMLInputElement
      const warningBox = document.getElementById('cleartextWarningBox') as HTMLElement
      const confirmCheckbox = document.getElementById('allowCleartextToken') as HTMLInputElement
      const testBtn = document.getElementById('testBtn') as HTMLButtonElement
      const saveBtn = document.getElementById('saveBtn') as HTMLButtonElement
      const statusBox = document.getElementById('statusBox') as HTMLElement

      expect(warningBox.hidden).toBe(true)

      serverUrlInput.value = 'http://comic.myvps.com:8000'
      serverUrlInput.dispatchEvent(new Event('input'))
      tokenInput.value = 'curator-secret-token'
      tokenInput.dispatchEvent(new Event('input'))

      // Warning box immediately reveals and checkbox starts unchecked
      expect(warningBox.hidden).toBe(false)
      expect(confirmCheckbox.checked).toBe(false)

      const fetchMock = vi.fn<FetchFn>().mockResolvedValue(
        new Response(JSON.stringify({ auth_required: true, can_write: true, role: 'admin' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      globalThis.fetch = fetchMock

      // 1. Test connection without checking confirmation -> blocked, zero fetch or permission request
      testBtn.click()
      await flushMicrotasks()
      expect(fetchMock).not.toHaveBeenCalled()
      expect(chrome.permissions.request).not.toHaveBeenCalled()
      expect(statusBox.classList.contains('error')).toBe(true)

      // 2. Save without checking confirmation -> blocked, zero storage write
      saveBtn.click()
      await flushMicrotasks()
      expect(chrome.storage.local.set).not.toHaveBeenCalled()

      // 3. User explicitly checks confirmation -> test & save proceed cleanly
      confirmCheckbox.checked = true
      confirmCheckbox.dispatchEvent(new Event('change'))

      testBtn.click()
      expect(chrome.permissions.request).toHaveBeenCalledWith({
        origins: ['http://comic.myvps.com:8000/*'],
      })
      await flushMicrotasks()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(statusBox.classList.contains('success')).toBe(true)

      saveBtn.click()
      await flushMicrotasks()
      expect(store.cleartextConfirmedOrigin).toBe('http://comic.myvps.com:8000')

      // 4. Editing URL to a DIFFERENT non-loopback http:// origin resets confirmation checkbox
      serverUrlInput.value = 'http://other-host.example.com:8000'
      serverUrlInput.dispatchEvent(new Event('input'))
      expect(confirmCheckbox.checked).toBe(false)

      // 5. Service-worker defense-in-depth: blocks unconfirmed cleartext token in storage
      fetchMock.mockClear()
      store.serverUrl = 'http://unconfirmed.example.com:8000'
      store.token = 'curator-secret-token'
      store.cleartextConfirmedOrigin = ''

      const blockedSwRes = await importComic({ source: 'jm', id: '50001', name: '禁漫天堂' })
      expect(blockedSwRes).toEqual({ ok: false })
      expect(fetchMock).not.toHaveBeenCalled()
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: 'WARN' })
      expect(chrome.runtime.openOptionsPage).toHaveBeenCalled()

      // Once confirmed for that exact origin, service-worker permits the import
      store.cleartextConfirmedOrigin = 'http://unconfirmed.example.com:8000'
      globalThis.fetch = vi.fn<FetchFn>().mockResolvedValueOnce(
        new Response(JSON.stringify({ from_cache: false, meta: { title: 'Confirmed' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      const allowedSwRes = await importComic({ source: 'jm', id: '50002', name: '禁漫天堂' })
      expect(allowedSwRes.ok).toBe(true)
    })
  })
})
