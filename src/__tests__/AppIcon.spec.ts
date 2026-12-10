import { describe, it, expect } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import AppIcon from '@/components/AppIcon.vue'
import { ICON_REGISTRY, resolveIconClass, resolveIconSize } from '@/components/icons'

describe('AppIcon & icon registry', () => {
  it('renders close icon as pure CSS mask span with default md size and aria-hidden', () => {
    const wrapper = mount(AppIcon, {
      props: {
        name: 'close',
      },
    })

    expect(wrapper.element.tagName).toBe('SPAN')
    expect(wrapper.classes()).toContain('app-icon')
    expect(wrapper.classes()).toContain('app-icon--close')
    expect(wrapper.classes()).toContain(ICON_REGISTRY.close)
    expect(wrapper.attributes('aria-hidden')).toBe('true')
    expect(wrapper.attributes('style')).toContain('--_icon-size: 16px')
  })

  it('maps preset, numeric, and arbitrary CSS lengths to --_icon-size', () => {
    expect(resolveIconSize('xs')).toBe('12px')
    expect(resolveIconSize('sm')).toBe('14px')
    expect(resolveIconSize('lg')).toBe('20px')
    expect(resolveIconSize(18)).toBe('18px')
    expect(resolveIconSize('22')).toBe('22px')
    expect(resolveIconSize('14.5')).toBe('14.5px')
    expect(resolveIconSize('1.5rem')).toBe('1.5rem')

    const wrapper = mount(AppIcon, {
      props: {
        name: 'heart-filled',
        size: 'lg',
      },
    })

    expect(wrapper.classes()).toContain('app-icon--heart-filled')
    expect(wrapper.classes()).toContain('i-ph-heart-fill')
    expect(wrapper.attributes('style')).toContain('--_icon-size: 20px')
  })

  it('distinguishes outline heart from filled heart', () => {
    const outline = mount(AppIcon, { props: { name: 'heart', size: 'sm' } })
    const filled = mount(AppIcon, { props: { name: 'heart-filled', size: 'sm' } })

    expect(outline.classes()).toContain('i-ph-heart')
    expect(filled.classes()).toContain('i-ph-heart-fill')
  })

  it('renders nothing for unregistered names, non-strings, or Object.prototype keys', () => {
    expect(resolveIconClass('non-existent-icon')).toBeUndefined()
    expect(resolveIconClass('constructor')).toBeUndefined()
    expect(resolveIconClass('toString')).toBeUndefined()
    expect(resolveIconClass({ toString: () => 'close' } as unknown as string)).toBeUndefined()

    const wrapper = mount(AppIcon, {
      props: {
        name: 'constructor',
      },
    })

    expect(wrapper.find('.app-icon').exists()).toBe(false)
  })
})
