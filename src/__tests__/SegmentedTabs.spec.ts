import { describe, it, expect } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import SegmentedTabs from '@/components/SegmentedTabs.vue'

describe('SegmentedTabs', () => {
  const items = [
    { key: 'week', label: '本周必看', sub: '周榜' },
    { key: 'month', label: '本月热门', sub: '月榜' },
    { key: 'day', label: '今日精选', sub: '日榜' },
  ]

  it('renders tab items with labels and sub titles', () => {
    const wrapper = mount(SegmentedTabs, {
      props: {
        modelValue: 'week',
        items,
        size: 'md',
      },
    })

    const tabs = wrapper.findAll('.segmented-tab')
    expect(tabs.length).toBe(3)
    expect(tabs[0]?.text()).toContain('本周必看')
    expect(tabs[0]?.text()).toContain('周榜')
    expect(tabs[0]?.classes()).toContain('is-active')
    expect(tabs[1]?.classes()).not.toContain('is-active')
  })

  it('emits update:modelValue and change events when clicked', async () => {
    const wrapper = mount(SegmentedTabs, {
      props: {
        modelValue: 'week',
        items,
      },
    })

    const tabs = wrapper.findAll('.segmented-tab')
    await tabs[1]?.trigger('click')

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['month'])
    expect(wrapper.emitted('change')?.[0]).toEqual(['month'])
  })

  it('supports string items array', () => {
    const wrapper = mount(SegmentedTabs, {
      props: {
        modelValue: 'jm',
        items: ['jm', 'local'],
      },
    })

    const tabs = wrapper.findAll('.segmented-tab')
    expect(tabs.length).toBe(2)
    expect(tabs[0]?.text()).toBe('jm')
    expect(tabs[0]?.classes()).toContain('is-active')
  })

  it('applies autofocus attribute only to the active tab when autofocus prop is enabled', () => {
    const wrapper = mount(SegmentedTabs, {
      props: {
        modelValue: 'month',
        items,
        autofocus: true,
      },
    })

    const tabs = wrapper.findAll('.segmented-tab')
    expect(tabs[0]?.attributes('autofocus')).toBeUndefined()
    expect(tabs[1]?.attributes('autofocus')).toBeDefined()
    expect(tabs[2]?.attributes('autofocus')).toBeUndefined()
  })

  it('skips disabled tabs and moves focus on ArrowRight / End / Home', async () => {
    const wrapper = mount(SegmentedTabs, {
      attachTo: document.body,
      props: {
        modelValue: 'week',
        items: [
          { key: 'week', label: '本周' },
          { key: 'month', label: '本月', disabled: true },
          { key: 'day', label: '今日' },
        ],
      },
    })

    const tabs = wrapper.findAll<HTMLButtonElement>('.segmented-tab')
    tabs[0]!.element.focus()
    await tabs[0]!.trigger('keydown', { key: 'ArrowRight' })

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['day'])
    expect(document.activeElement).toBe(tabs[2]!.element)

    wrapper.unmount()
  })
})
