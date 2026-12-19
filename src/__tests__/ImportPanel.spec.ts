import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import ImportPanel from '@/components/ImportPanel.vue'
import type { ComicDetail } from '@/types'

const mockRouterPush = vi.fn<(to: unknown) => void>()
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return {
    ...actual,
    useRouter: () => ({
      push: mockRouterPush,
    }),
  }
})

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      importLocalPath: vi.fn<
        () => Promise<{
          meta: {
            source: string
            source_id: string
            display_id: string
            title: string
            page_count: number
          }
        }>
      >(),
      importComic: vi.fn<(req: unknown) => Promise<unknown>>(),
      getSettings: vi
        .fn<() => Promise<{ concurrency: number; guest_hide_new_comics: boolean }>>()
        .mockResolvedValue({ concurrency: 4, guest_hide_new_comics: false }),
      getLibrary: vi.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
      getSources: vi.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
    },
    onAuthSuccess: vi.fn<() => () => void>(() => () => {}),
    onUnauthorized: vi.fn<() => void>(),
  }
})

const mockToast = vi.fn<(msg: string, type?: string) => void>()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({
    toast: mockToast,
  }),
}))

describe('ImportPanel Component', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setActivePinia(createTestPinia())
  })

  it('renders JM tab by default with remote download settings', () => {
    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      global: {
        plugins: [pinia],
      },
    })

    // Tabs
    const tablist = wrapper.find('[role="tablist"]')
    expect(tablist.exists()).toBe(true)
    expect(tablist.attributes('aria-label')).toBe('收录来源')
    const tabs = wrapper.findAll('.segmented-tab[role="tab"]')
    expect(tabs[0]?.text()).toBe('禁漫车号')
    expect(tabs[0]?.classes()).toContain('is-active')
    expect(tabs[0]?.attributes('aria-selected')).toBe('true')
    expect(tabs[1]?.text()).toBe('哔咔漫画')
    expect(tabs[2]?.text()).toBe('拷贝漫画')
    expect(tabs[3]?.text()).toBe('本地自建 / 拆帧')

    // JM input form
    expect(wrapper.find('.field-prefix').text()).toBe('JM')

    // In JM tab, both "同时存档全部画页" and "下载并发" are visible
    expect(wrapper.text()).toContain('同时存档全部画页')
    expect(wrapper.text()).toContain('下载并发')
    expect(wrapper.text()).toContain('新入库默认对访客隐藏')
  })

  it('renders PicAcg tab when clicking 哔咔漫画', async () => {
    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      global: {
        plugins: [pinia],
      },
    })

    const tabs = wrapper.findAll('.segmented-tab[role="tab"]')
    // Click "哔咔漫画" tab
    await tabs[1]?.trigger('click')
    expect(tabs[1]?.classes()).toContain('is-active')

    // PicAcg input form
    expect(wrapper.find('.field-prefix').text()).toBe('PICA')
    expect(wrapper.text()).toContain('同时存档全部画页')
    expect(wrapper.text()).toContain('下载并发')
  })

  it('renders CopyManga tab when clicking 拷贝漫画', async () => {
    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      global: {
        plugins: [pinia],
      },
    })

    const tabs = wrapper.findAll('.segmented-tab[role="tab"]')
    // Click "拷贝漫画" tab
    await tabs[2]?.trigger('click')
    expect(tabs[2]?.classes()).toContain('is-active')

    // CopyManga input form
    expect(wrapper.find('.field-prefix').text()).toBe('COPY')
    expect(wrapper.text()).toContain('同时存档全部画页')
    expect(wrapper.text()).toContain('下载并发')
  })

  it('hides "同时存档全部画页" and "下载并发" when switching to local tab', async () => {
    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      global: {
        plugins: [pinia],
      },
    })

    const tabs = wrapper.findAll('.segmented-tab[role="tab"]')
    // Click "本地自建 / 拆帧" tab
    await tabs[3]?.trigger('click')
    expect(tabs[3]?.classes()).toContain('is-active')

    // Local input form
    expect(wrapper.find('.field-prefix').text()).toBe('PATH')
    expect(wrapper.text()).toContain('进入自建图集工坊')

    // In Local tab, remote download settings should be hidden
    expect(wrapper.text()).not.toContain('同时存档全部画页')
    expect(wrapper.text()).not.toContain('下载并发')

    // But library-wide preference "新入库默认对访客隐藏" remains
    expect(wrapper.text()).toContain('新入库默认对访客隐藏')
  })

  it('supports keyboard ArrowRight navigation across source tabs', async () => {
    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      global: {
        plugins: [pinia],
      },
    })

    const tabs = wrapper.findAll('.segmented-tab[role="tab"]')
    await tabs[0]?.trigger('keydown', { key: 'ArrowRight' })
    expect(tabs[1]?.classes()).toContain('is-active')
    expect(wrapper.find('.field-prefix').text()).toBe('PICA')
  })

  it('hides internal segmented tabs and locks to picacg when source="picacg" prop is provided', () => {
    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      props: {
        source: 'picacg',
      },
      global: {
        plugins: [pinia],
      },
    })

    // Panel tabs should NOT be rendered when source prop is provided (decoupled architecture)
    expect(wrapper.findAll('[role="tab"]').length).toBe(0)

    // Displays PicAcg dedicated heading and input
    expect(wrapper.text()).toContain('收录哔咔画卷')
    expect(wrapper.find('.field-prefix').text()).toBe('PICA')
    expect(wrapper.text()).toContain('同时存档全部画页')
  })

  it('hides internal segmented tabs and locks to copymanga when source="copymanga" prop is provided', () => {
    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      props: {
        source: 'copymanga',
      },
      global: {
        plugins: [pinia],
      },
    })

    expect(wrapper.findAll('[role="tab"]').length).toBe(0)
    expect(wrapper.text()).toContain('收录拷贝漫画')
    expect(wrapper.find('.field-prefix').text()).toBe('COPY')
    expect(wrapper.text()).toContain('同时存档全部画页')
  })

  it('hides internal segmented tabs and locks to local when source="local" prop is provided', () => {
    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      props: {
        source: 'local',
      },
      global: {
        plugins: [pinia],
      },
    })

    expect(wrapper.findAll('[role="tab"]').length).toBe(0)
    expect(wrapper.text()).toContain('收录本地图集')
    expect(wrapper.find('.field-prefix').text()).toBe('PATH')
  })

  it('toggles is-mobile-collapsed class when mobile collapse bar is clicked', async () => {
    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      global: {
        plugins: [pinia],
      },
    })

    // Initially collapsed on mobile by default
    expect(wrapper.classes()).toContain('is-mobile-collapsed')

    const bar = wrapper.find('.mobile-collapse-bar')
    await bar.trigger('click')

    // Expanded
    expect(wrapper.classes()).not.toContain('is-mobile-collapsed')

    // Click again to collapse
    await bar.trigger('click')
    expect(wrapper.classes()).toContain('is-mobile-collapsed')
  })

  it('toasts allocated display_id after local path import', async () => {
    const { api } = await import('@/api/client')
    vi.mocked(api.importLocalPath).mockResolvedValue({
      meta: {
        source: 'local',
        source_id: '2899054',
        display_id: 'LOC_2899054',
        title: '2899054',
        page_count: 12,
      },
    } as ComicDetail)

    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      global: {
        plugins: [pinia],
      },
    })

    const tabs = wrapper.findAll('.segmented-tab[role="tab"]')
    await tabs[3]?.trigger('click')
    await wrapper.get('input[aria-label="服务器本地目录路径"]').setValue('/data/2899054')
    await wrapper.get('form.import-form').trigger('submit')
    await flushPromises()

    expect(mockToast).toHaveBeenCalledWith('已收录《2899054》（LOC_2899054，共 12 页）', 'info')
  })

  it('validates JM car number supporting 3 to 10 digits', async () => {
    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      global: {
        plugins: [pinia],
      },
    })

    const input = wrapper.get('input[aria-label="禁漫车号"]')
    const submitBtn = wrapper.get('button.import-submit-btn')

    // 2 digits: disabled
    await input.setValue('12')
    expect((submitBtn.element as HTMLButtonElement).disabled).toBe(true)

    // 3 digits: enabled
    await input.setValue('123')
    expect((submitBtn.element as HTMLButtonElement).disabled).toBe(false)

    // 3 digits with JM prefix: enabled
    await input.setValue('JM123')
    expect((submitBtn.element as HTMLButtonElement).disabled).toBe(false)

    // 10 digits: enabled
    await input.setValue('1234567890')
    expect((submitBtn.element as HTMLButtonElement).disabled).toBe(false)

    // 11 digits: disabled
    await input.setValue('12345678901')
    expect((submitBtn.element as HTMLButtonElement).disabled).toBe(true)
  })

  it('validates CopyManga pathword and web link', async () => {
    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      props: {
        source: 'copymanga',
      },
      global: {
        plugins: [pinia],
      },
    })

    const input = wrapper.get('input[aria-label="拷贝漫画 pathword 或网页链接"]')
    const submitBtn = wrapper.get('button.import-submit-btn')

    // Empty: disabled
    await input.setValue('')
    expect((submitBtn.element as HTMLButtonElement).disabled).toBe(true)

    // Slug: enabled
    await input.setValue('xiangyaochengweiyingzhishilizhe')
    expect((submitBtn.element as HTMLButtonElement).disabled).toBe(false)

    // Full URL: enabled
    await input.setValue('https://www.mangacopy.com/comic/xiangyaochengweiyingzhishilizhe')
    expect((submitBtn.element as HTMLButtonElement).disabled).toBe(false)
  })

  it('redirects to existing comic and shows info toast when from_cache is true', async () => {
    const { api } = await import('@/api/client')
    vi.mocked(api.importComic).mockResolvedValue({
      meta: {
        source: 'jm',
        source_id: '123456',
        display_id: 'JM123456',
        title: '已存在的禁漫',
        page_count: 20,
      } as unknown as ComicDetail['meta'],
      from_cache: true,
      prefetched: 0,
      warnings: [],
    })

    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      global: { plugins: [pinia] },
    })

    await wrapper.get('input[aria-label="禁漫车号"]').setValue('123456')
    await wrapper.get('form.import-form').trigger('submit')
    await flushPromises()

    expect(mockToast).toHaveBeenCalledWith('该作品已在馆内，正在为您前往《已存在的禁漫》', 'info')
    expect(mockRouterPush).toHaveBeenCalledWith({
      name: 'comic-detail',
      params: { source: 'jm', sourceId: '123456' },
    })
  })

  it('shows localized mirror toast and does not swallow warnings', async () => {
    const { api } = await import('@/api/client')
    vi.mocked(api.importComic).mockResolvedValue({
      meta: {
        source: 'jm',
        source_id: '654321',
        display_id: 'JM654321',
        title: '新入库禁漫',
        page_count: 25,
      } as unknown as ComicDetail['meta'],
      from_cache: false,
      prefetched: 0,
      warnings: ['部分画页拉取超时'],
      cross_matches: [
        {
          source: 'picacg',
          source_id: 'pica999',
          display_id: 'PICA999',
          title: '异源哔咔版本',
          page_count: 25,
        },
      ],
    })

    const pinia = createTestPinia()
    const wrapper = mount(ImportPanel, {
      global: { plugins: [pinia] },
    })

    await wrapper.get('input[aria-label="禁漫车号"]').setValue('654321')
    await wrapper.get('form.import-form').trigger('submit')
    await flushPromises()

    // 1. Mirror toast is shown with localized source name
    expect(mockToast).toHaveBeenCalledWith(
      '收录成功，检测到馆内已存在异源同名作品：【哔咔】《异源哔咔版本》',
      'info',
    )
    // 2. Warning toast is NOT swallowed
    expect(mockToast).toHaveBeenCalledWith(expect.anything(), 'error')
  })
})
