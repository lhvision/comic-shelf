import { describe, it, expect, vi } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import AppButton from '@/components/AppButton.vue'

describe('AppButton', () => {
  it('renders default secondary medium button', () => {
    const wrapper = mount(AppButton, {
      slots: {
        default: '点击确认',
      },
    })

    expect(wrapper.text()).toBe('点击确认')
    expect(wrapper.classes()).toContain('btn')
    expect(wrapper.classes()).toContain('btn-secondary')
    expect(wrapper.classes()).toContain('btn-md')
    expect(wrapper.element.tagName.toLowerCase()).toBe('button')
  })

  it('renders with custom variant and size including success', () => {
    const wrapper = mount(AppButton, {
      props: {
        variant: 'success',
        size: 'sm',
      },
      slots: {
        default: '已在书架',
      },
    })

    expect(wrapper.classes()).toContain('btn')
    expect(wrapper.classes()).toContain('btn-success')
    expect(wrapper.classes()).toContain('btn-sm')
  })

  it('renders loading spinner and disables button when loading is true', () => {
    const wrapper = mount(AppButton, {
      props: {
        loading: true,
      },
      slots: {
        default: '保存中',
      },
    })

    expect(wrapper.find('.btn-spinner').exists()).toBe(true)
    expect(wrapper.find('.btn-content').text()).toBe('保存中')
    expect(wrapper.classes()).toContain('is-loading')
    expect(wrapper.classes()).toContain('is-disabled')
    expect((wrapper.element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.attributes('aria-busy')).toBe('true')
  })

  it('emits click event when clicked', async () => {
    const wrapper = mount(AppButton, {
      slots: {
        default: '触发',
      },
    })

    await wrapper.trigger('click')
    expect(wrapper.emitted('click')?.length).toBe(1)
  })

  it('does not emit click when disabled', async () => {
    const wrapper = mount(AppButton, {
      props: {
        disabled: true,
      },
      slots: {
        default: '不可用',
      },
    })

    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toBeUndefined()
  })

  it('supports polymorphic rendering as a link when href is passed', async () => {
    const wrapper = mount(AppButton, {
      props: {
        href: 'https://example.com',
        target: '_blank',
      },
      slots: {
        default: '外部链接',
      },
    })

    expect(wrapper.element.tagName.toLowerCase()).toBe('a')
    expect(wrapper.attributes('href')).toBe('https://example.com')
    expect(wrapper.attributes('target')).toBe('_blank')
    expect(wrapper.attributes('rel')).toBe('noopener noreferrer')
    // 保持原生链接无障碍语义，禁止强覆写 role="button" 导致屏幕阅读器误报及 Space 键失效
    expect(wrapper.attributes('role')).toBeUndefined()

    await wrapper.trigger('click')
    expect(wrapper.emitted('click')?.length).toBe(1)
  })

  it('intercepts clicks on polymorphic link when disabled or loading', async () => {
    const wrapper = mount(AppButton, {
      props: {
        href: 'https://example.com',
        disabled: true,
      },
      slots: {
        default: '不可用链接',
      },
    })

    expect(wrapper.element.tagName.toLowerCase()).toBe('a')
    expect(wrapper.attributes('href')).toBeUndefined()
    expect(wrapper.attributes('role')).toBe('link')
    expect(wrapper.attributes('aria-disabled')).toBe('true')
    expect(wrapper.attributes('tabindex')).toBe('-1')
    expect(wrapper.classes()).toContain('is-disabled')

    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    const preventSpy = vi.spyOn(event, 'preventDefault')
    wrapper.element.dispatchEvent(event)

    expect(preventSpy).toHaveBeenCalled()
    expect(wrapper.emitted('click')).toBeUndefined()

    // 启用态恢复原生链接语义，不设置 role
    await wrapper.setProps({ disabled: false } as Record<string, unknown>)
    expect(wrapper.attributes('href')).toBe('https://example.com')
    expect(wrapper.attributes('role')).toBeUndefined()
    expect(wrapper.attributes('aria-disabled')).toBeUndefined()

    // 加载态同样剥离 href 并保留 role="link" 与点击拦截
    await wrapper.setProps({ loading: true } as Record<string, unknown>)
    expect(wrapper.element.tagName.toLowerCase()).toBe('a')
    expect(wrapper.attributes('href')).toBeUndefined()
    expect(wrapper.attributes('role')).toBe('link')
    expect(wrapper.attributes('aria-disabled')).toBe('true')
    expect(wrapper.attributes('aria-busy')).toBe('true')
    expect(wrapper.attributes('tabindex')).toBe('-1')

    const loadingEvent = new MouseEvent('click', { bubbles: true, cancelable: true })
    const loadingPreventSpy = vi.spyOn(loadingEvent, 'preventDefault')
    wrapper.element.dispatchEvent(loadingEvent)
    expect(loadingPreventSpy).toHaveBeenCalled()
    expect(wrapper.emitted('click')).toBeUndefined()
  })

  it('supports RouterLink polymorphism when to prop is provided', () => {
    const wrapper = mount(AppButton, {
      props: {
        to: '/comic/jm/123456',
        variant: 'primary',
      },
      slots: {
        default: '查看详情',
      },
      global: {
        stubs: {
          RouterLink: {
            template: '<a :to="to"><slot /></a>',
            props: ['to'],
          },
        },
      },
    })

    expect(wrapper.classes()).toContain('btn-primary')
    expect(wrapper.attributes('to')).toBe('/comic/jm/123456')
    expect(wrapper.text()).toBe('查看详情')
  })

  it('supports icon-only button mode with shape circle and square', () => {
    const circleBtn = mount(AppButton, {
      props: {
        shape: 'circle',
        icon: 'arrow-left',
        size: 'sm',
      },
      attrs: {
        'aria-label': '返回上一页',
      },
    })

    expect(circleBtn.classes()).toContain('btn-shape-circle')
    expect(circleBtn.classes()).toContain('is-icon-only')
    expect(circleBtn.classes()).toContain('btn-sm')
    expect(circleBtn.findComponent({ name: 'AppIcon' }).exists()).toBe(true)

    const squareBtn = mount(AppButton, {
      props: {
        shape: 'square',
        icon: 'refresh',
      },
      attrs: {
        'aria-label': '刷新',
      },
    })

    expect(squareBtn.classes()).toContain('btn-shape-square')
    expect(squareBtn.classes()).toContain('is-icon-only')
  })

  it('renders prefix icon alongside text when both icon and text are provided', () => {
    const wrapper = mount(AppButton, {
      props: {
        icon: 'book-open',
        variant: 'ghost',
      },
      slots: {
        default: '展开全部',
      },
    })

    expect(wrapper.classes()).not.toContain('is-icon-only')
    expect(wrapper.find('.btn-prefix').exists()).toBe(true)
    expect(wrapper.find('.btn-content').text()).toBe('展开全部')
  })

  it('supports reader dark room theme', () => {
    const wrapper = mount(AppButton, {
      props: {
        theme: 'reader',
        variant: 'ghost',
      },
      slots: {
        default: '暗室按钮',
      },
    })

    expect(wrapper.classes()).toContain('is-reader')
    expect(wrapper.classes()).toContain('btn-ghost')
  })

  it('renders suffix icon when iconPosition is right', () => {
    const wrapper = mount(AppButton, {
      props: {
        icon: 'arrow-right',
        iconPosition: 'right',
      },
      slots: {
        default: '下一话',
      },
    })

    expect(wrapper.find('.btn-prefix').exists()).toBe(false)
    expect(wrapper.find('.btn-suffix').exists()).toBe(true)
    expect(wrapper.find('.btn-content').text()).toBe('下一话')
  })

  it('renders both icon and text slot without suppression when shape is specified with text', () => {
    const wrapper = mount(AppButton, {
      props: {
        shape: 'square',
        icon: 'plus',
      },
      slots: {
        default: '新增话',
      },
    })

    expect(wrapper.classes()).toContain('btn-shape-square')
    expect(wrapper.classes()).not.toContain('is-icon-only')
    expect(wrapper.find('.btn-prefix').exists()).toBe(true)
    expect(wrapper.find('.btn-content').text()).toBe('新增话')
  })

  it('renders borderless text variant with touch-target--y on compact sizes and reader theme support', () => {
    const xsText = mount(AppButton, {
      props: {
        variant: 'text',
        size: 'xs',
      },
      slots: {
        default: '展开全文',
      },
    })

    expect(xsText.classes()).toContain('btn')
    expect(xsText.classes()).toContain('btn-text')
    expect(xsText.classes()).toContain('btn-xs')
    expect(xsText.classes()).toContain('touch-target--y')

    const iconText = mount(AppButton, {
      props: {
        variant: 'text',
        shape: 'square',
        size: 'xs',
        icon: 'close',
      },
      attrs: {
        'aria-label': '删除记录',
      },
    })

    expect(iconText.classes()).toContain('btn-text')
    expect(iconText.classes()).toContain('btn-shape-square')
    expect(iconText.classes()).toContain('is-icon-only')
    expect(iconText.classes()).toContain('touch-target')
    expect(iconText.classes()).not.toContain('touch-target--y')

    const readerText = mount(AppButton, {
      props: {
        variant: 'text',
        theme: 'reader',
        size: 'sm',
      },
      slots: {
        default: '暗室轻按钮',
      },
    })

    expect(readerText.classes()).toContain('btn-text')
    expect(readerText.classes()).toContain('is-reader')
    expect(readerText.classes()).toContain('touch-target--y')
  })

  it('forwards caller tabindex without overwriting it with undefined', () => {
    const attrBtn = mount(AppButton, {
      props: {
        variant: 'text',
        size: 'xs',
      },
      attrs: {
        tabindex: '-1',
      },
      slots: {
        default: '清空',
      },
    })

    expect(attrBtn.attributes('tabindex')).toBe('-1')

    const propBtn = mount(AppButton, {
      props: {
        variant: 'text',
        tabindex: -1,
      },
      slots: {
        default: '删除',
      },
    })

    expect(propBtn.attributes('tabindex')).toBe('-1')

    const defaultBtn = mount(AppButton, {
      slots: {
        default: '默认',
      },
    })

    expect(defaultBtn.attributes('tabindex')).toBeUndefined()
  })

  it('enforces tabindex="-1" on disabled or loading polymorphic links and restores caller tabindex when re-enabled', async () => {
    const link = mount(AppButton, {
      props: {
        href: 'https://example.com',
        disabled: true,
        tabindex: 0,
      },
      slots: {
        default: '外链',
      },
    })

    expect(link.attributes('tabindex')).toBe('-1')
    expect(link.attributes('role')).toBe('link')
    expect(link.attributes('aria-disabled')).toBe('true')

    await link.setProps({ disabled: false } as Record<string, unknown>)
    expect(link.attributes('tabindex')).toBe('0')
    expect(link.attributes('role')).toBeUndefined()
    expect(link.attributes('aria-disabled')).toBeUndefined()

    await link.setProps({ loading: true } as Record<string, unknown>)
    expect(link.attributes('tabindex')).toBe('-1')
    expect(link.attributes('role')).toBe('link')
    expect(link.attributes('aria-disabled')).toBe('true')
  })

  it('blocks navigation on disabled or loading RouterLink by rendering non-navigable span[role="link"]', async () => {
    const routerLinkStub = {
      template: '<a class="stub-router-link" :href="String(to)"><slot /></a>',
      props: ['to'],
    }
    const wrapper = mount(AppButton, {
      props: {
        to: '/comic/jm/123456',
        disabled: true,
        target: '_blank',
      },
      slots: {
        default: '查看详情',
      },
      global: {
        stubs: {
          RouterLink: routerLinkStub,
        },
      },
    })

    expect(wrapper.element.tagName.toLowerCase()).toBe('span')
    expect(wrapper.attributes('role')).toBe('link')
    expect(wrapper.attributes('aria-disabled')).toBe('true')
    expect(wrapper.attributes('tabindex')).toBe('-1')
    expect(wrapper.attributes('href')).toBeUndefined()
    expect(wrapper.attributes('to')).toBeUndefined()
    expect(wrapper.attributes('target')).toBeUndefined()
    expect(wrapper.attributes('rel')).toBeUndefined()
    expect(wrapper.classes()).toContain('is-disabled')

    const disabledClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    const preventSpy = vi.spyOn(disabledClick, 'preventDefault')
    wrapper.element.dispatchEvent(disabledClick)
    expect(preventSpy).toHaveBeenCalled()
    expect(wrapper.emitted('click')).toBeUndefined()

    // Re-enabling restores RouterLink with native link semantics (no role="link" override)
    await wrapper.setProps({ disabled: false } as Record<string, unknown>)
    expect(wrapper.element.tagName.toLowerCase()).toBe('a')
    expect(wrapper.classes()).toContain('stub-router-link')
    expect(wrapper.attributes('href')).toBe('/comic/jm/123456')
    expect(wrapper.attributes('role')).toBeUndefined()
    expect(wrapper.attributes('aria-disabled')).toBeUndefined()
    expect(wrapper.attributes('rel')).toBe('noopener noreferrer')

    // Loading state also blocks RouterLink navigation and renders spinner
    await wrapper.setProps({ loading: true } as Record<string, unknown>)
    expect(wrapper.element.tagName.toLowerCase()).toBe('span')
    expect(wrapper.attributes('role')).toBe('link')
    expect(wrapper.attributes('aria-disabled')).toBe('true')
    expect(wrapper.attributes('aria-busy')).toBe('true')
    expect(wrapper.attributes('tabindex')).toBe('-1')
    expect(wrapper.attributes('href')).toBeUndefined()
    expect(wrapper.find('.btn-spinner').exists()).toBe(true)

    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toBeUndefined()
  })

  it('always merges noopener noreferrer when target="_blank" even with custom rel without duplication', () => {
    const withExternal = mount(AppButton, {
      props: {
        href: 'https://example.com',
        target: '_blank',
        rel: 'external',
      },
      slots: { default: '外链' },
    })
    expect(withExternal.attributes('rel')).toBe('external noopener noreferrer')

    const withPartial = mount(AppButton, {
      props: {
        href: 'https://example.com',
        target: '_blank',
        rel: 'noopener external',
      },
      slots: { default: '外链' },
    })
    expect(withPartial.attributes('rel')).toBe('noopener external noreferrer')

    const withMixedCase = mount(AppButton, {
      props: {
        href: 'https://example.com',
        target: '_BLANK',
        rel: 'NOOPENER  NoReferrer external',
      },
      slots: { default: '外链' },
    })
    expect(withMixedCase.attributes('rel')).toBe('NOOPENER NoReferrer external')

    const nonBlank = mount(AppButton, {
      props: {
        href: 'https://example.com',
        target: '_self',
        rel: 'nofollow',
      },
      slots: { default: '当前页链接' },
    })
    expect(nonBlank.attributes('rel')).toBe('nofollow')
  })
})
