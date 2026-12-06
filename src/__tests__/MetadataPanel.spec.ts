import { describe, it, expect } from 'vite-plus/test'
import { config, mount } from '@vue/test-utils'
import MetadataPanel from '@/components/MetadataPanel.vue'
import { formatDateTime } from '@/utils/format'
import type { ComicMeta } from '@/types'

config.global.stubs = {
  RouterLink: {
    template: '<a :href="to"><slot /></a>',
    props: ['to'],
  },
}

function makeMeta(partial: Partial<ComicMeta> = {}): ComicMeta {
  return {
    source: 'jm',
    source_id: '123456',
    display_id: 'JM123456',
    title: '测试漫画标题',
    authors: ['作者A'],
    works: ['原作B'],
    actors: ['角色C'],
    tags: ['同人', '汉化'],
    description: '',
    uploader: '测试上传者',
    page_count: 24,
    published_at: '2026-01-01',
    updated_at: '2026-01-02',
    views: '1000',
    likes: '200',
    comment_count: 10,
    favorite: false,
    cover_count: 4,
    source_url: 'https://example.com/comic/123456',
    pages: [],
    imported_at: '2026-01-01',
    last_checked_at: '2026-01-02',
    raw: {},
    ...partial,
  }
}

describe('MetadataPanel', () => {
  it('renders default fallback text when description is empty and does not show toggle button', () => {
    const wrapper = mount(MetadataPanel, {
      props: {
        meta: makeMeta({ description: '' }),
      },
    })

    expect(wrapper.find('.desc-toggle-btn').exists()).toBe(false)
    const content = wrapper.find('.description-content')
    expect(content.text()).toBe('原页面没有填写叙述。')
    expect(content.classes()).not.toContain('is-clamped')
    expect(content.classes()).not.toContain('is-expanded')
  })

  it('does not show toggle button when description is short (<= 3 lines and <= 90 chars)', () => {
    const wrapper = mount(MetadataPanel, {
      props: {
        meta: makeMeta({
          description: '第一行短简介\n第二行短简介\n第三行短简介',
        }),
      },
    })

    expect(wrapper.find('.desc-toggle-btn').exists()).toBe(false)
    const content = wrapper.find('.description-content')
    expect(content.classes()).not.toContain('is-clamped')
    expect(content.classes()).not.toContain('is-expanded')
  })

  it('renders toggle button and handles expand/collapse for long description (>90 chars)', async () => {
    const longText = '这是一段非常非常长的漫画叙述文字。'.repeat(6) // ~108 chars
    const wrapper = mount(MetadataPanel, {
      props: {
        meta: makeMeta({ description: longText }),
      },
    })

    const toggleBtn = wrapper.find('.desc-toggle-btn')
    expect(toggleBtn.exists()).toBe(true)
    expect(toggleBtn.attributes('aria-expanded')).toBe('false')
    expect(toggleBtn.attributes('aria-controls')).toBe('meta-description')
    expect(toggleBtn.text()).toContain('展开全文')

    const chevron = wrapper.find('.desc-chevron')
    expect(chevron.exists()).toBe(true)
    expect(chevron.classes()).not.toContain('is-rotated')

    const content = wrapper.find('.description-content')
    expect(content.attributes('id')).toBe('meta-description')
    expect(content.classes()).toContain('is-clamped')
    expect(content.classes()).not.toContain('is-expanded')

    // 点击展开
    await toggleBtn.trigger('click')

    expect(toggleBtn.attributes('aria-expanded')).toBe('true')
    expect(toggleBtn.text()).toContain('收起')
    expect(chevron.classes()).toContain('is-rotated')
    expect(content.classes()).toContain('is-expanded')
    expect(content.classes()).not.toContain('is-clamped')

    // 点击收起
    await toggleBtn.trigger('click')

    expect(toggleBtn.attributes('aria-expanded')).toBe('false')
    expect(toggleBtn.text()).toContain('展开全文')
    expect(chevron.classes()).not.toContain('is-rotated')
    expect(content.classes()).toContain('is-clamped')
    expect(content.classes()).not.toContain('is-expanded')
  })

  it('resets expanded state when switching comics via prop update', async () => {
    const longTextA = '这是漫画A的非常非常长的一段叙述文字内容。'.repeat(5)
    const longTextB = '这是漫画B的非常非常长的一段叙述文字内容。'.repeat(5)

    const wrapper = mount(MetadataPanel, {
      props: {
        meta: makeMeta({ display_id: 'JM001', description: longTextA }),
      },
    })

    const toggleBtn = wrapper.find('.desc-toggle-btn')
    // 展开漫画 A
    await toggleBtn.trigger('click')
    expect(wrapper.find('.description-content').classes()).toContain('is-expanded')

    // 切换到漫画 B
    await wrapper.setProps({
      meta: makeMeta({ display_id: 'JM002', description: longTextB }),
    } as Record<string, unknown>)

    // 应自动复位折叠
    expect(wrapper.find('.description-content').classes()).toContain('is-clamped')
    expect(wrapper.find('.description-content').classes()).not.toContain('is-expanded')
    expect(wrapper.find('.desc-toggle-btn').attributes('aria-expanded')).toBe('false')
  })

  it('renders toggle button when description has more than 3 line breaks', async () => {
    const multilineText = '第一行\n第二行\n第三行\n第四行'
    const wrapper = mount(MetadataPanel, {
      props: {
        meta: makeMeta({ description: multilineText }),
      },
    })

    const toggleBtn = wrapper.find('.desc-toggle-btn')
    expect(toggleBtn.exists()).toBe(true)
    const content = wrapper.find('.description-content')
    expect(content.classes()).toContain('is-clamped')
  })

  it('renders auto-update badge for remote multi-chapter comics and respects re-bound protection', () => {
    // 1. 普通多章节远程作品 -> 追更中
    const multiMeta = makeMeta({
      source: 'jm',
      chapters: [
        { id: 'c1', index: 1, title: '第 1 话', page_count: 10, start: 1 },
        { id: 'c2', index: 2, title: '第 2 话', page_count: 10, start: 11 },
      ],
      auto_update_interval_days: 15,
    })
    const w1 = mount(MetadataPanel, { props: { meta: multiMeta } })
    expect(w1.find('.auto-update-badge').exists()).toBe(true)
    expect(w1.find('.auto-update-badge').text()).toBe('追更中')
    expect(w1.text()).toContain('自动追更中（每 15 天巡检）')

    // 2. 重新装订作品 -> 重新装订保护，不显示追更中
    const reboundMeta = makeMeta({
      ...multiMeta,
      custom_pages: true,
    })
    const w2 = mount(MetadataPanel, { props: { meta: reboundMeta } })
    expect(w2.find('.custom-pages-badge').exists()).toBe(true)
    expect(w2.find('.custom-pages-badge').text()).toBe('重新装订')
    expect(w2.find('.auto-update-badge').exists()).toBe(false)
    expect(w2.text()).toContain('已重新装订保护（跳过远端追更）')

    // 3. 关闭自动追更 (interval = 0)
    const disabledMeta = makeMeta({
      ...multiMeta,
      auto_update_interval_days: 0,
    })
    const w3 = mount(MetadataPanel, { props: { meta: disabledMeta } })
    expect(w3.find('.auto-update-badge').exists()).toBe(false)
    expect(w3.text()).toContain('已关闭自动巡检')
  })

  it('renders mirror banner when mirrors prop is provided', () => {
    const wrapper = mount(MetadataPanel, {
      props: {
        meta: makeMeta(),
        mirrors: [
          {
            source: 'picacg',
            source_id: 'pica123',
            display_id: 'PICA123',
            title: '哔咔版本测试',
            page_count: 30,
          },
        ],
      },
      global: {
        stubs: {
          RouterLink: {
            template: '<a :href="to"><slot /></a>',
            props: ['to'],
          },
        },
      },
    })

    expect(wrapper.find('.meta-mirrors-banner').exists()).toBe(true)
    expect(wrapper.find('.mirror-banner-lead').text()).toContain('馆内亦藏：')
    expect(wrapper.find('.mirror-src').text()).toBe('【哔咔】')
    expect(wrapper.find('.mirror-title').text()).toBe('哔咔版本测试')
    expect(wrapper.find('.mirror-p').text()).toBe('30P')
  })

  it('renders unbroken URL description correctly without breaking structure', () => {
    const urlDesc = 'https://www.melonbooks.co.jp/detail/detail.php?product_id=1566028'
    const wrapper = mount(MetadataPanel, {
      props: {
        meta: makeMeta({ description: urlDesc }),
      },
    })
    const content = wrapper.find('.description-content')
    expect(content.text()).toBe(urlDesc)
  })

  it('renders ultra-long display_id stamp with title attribute alongside auto-update badge', () => {
    const longId = 'COPY_xiangyaochengweiyingzhishilizhedadadadsda1234567890'
    const wrapper = mount(MetadataPanel, {
      props: {
        meta: makeMeta({
          source: 'copymanga',
          display_id: longId,
          chapters: [
            { id: 'c1', index: 1, title: '第 1 话', page_count: 10, start: 1 },
            { id: 'c2', index: 2, title: '第 2 话', page_count: 10, start: 11 },
          ],
          auto_update_interval_days: 15,
        }),
      },
    })
    const metaId = wrapper.find('.meta-id')
    expect(metaId.exists()).toBe(true)
    expect(metaId.text()).toBe(longId)
    expect(metaId.attributes('title')).toBe(longId)
    expect(wrapper.find('.auto-update-badge').exists()).toBe(true)
  })

  it('shows neutral loading copy for placeholder-absent fields when loading is true', () => {
    const wrapper = mount(MetadataPanel, {
      props: {
        meta: makeMeta({ uploader: '', description: '' }),
        loading: true,
      },
    })
    expect(wrapper.text()).toContain('加载中…')
    expect(wrapper.text()).toContain('正在载入作品简介…')
    expect(wrapper.text()).not.toContain('原页面没有填写叙述。')
  })

  it('preserves date-only fields verbatim and formats full UTC datetime strings to local time', () => {
    const utcTimestamp = '2026-12-06 19:25:00'
    const wrapper = mount(MetadataPanel, {
      props: {
        meta: makeMeta({
          source: 'local',
          published_at: '2026-01-01',
          updated_at: utcTimestamp,
        }),
      },
    })

    expect(wrapper.text()).toContain('2026-01-01')
    expect(wrapper.text()).toContain(formatDateTime(utcTimestamp))
  })
})
