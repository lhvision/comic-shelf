import { describe, it, expect } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import ReaderZoomBar from '@/components/reader/ReaderZoomBar.vue'

describe('ReaderZoomBar', () => {
  it('renders reset button and emits reset on click', async () => {
    const wrapper = mount(ReaderZoomBar, {
      props: {
        clarityLevel: 'off',
      },
    })

    const toolbar = wrapper.find('[role="toolbar"]')
    expect(toolbar.exists()).toBe(true)
    expect(toolbar.attributes('aria-label')).toBe('画页放大控制')

    const resetBtn = wrapper.find('.reader-zoom-reset-btn')
    expect(resetBtn.exists()).toBe(true)
    expect(resetBtn.text()).toContain('还原视图')
    expect(wrapper.findComponent({ name: 'IconRefresh' }).exists()).toBe(true)

    await resetBtn.trigger('click')
    expect(wrapper.emitted('reset')).toHaveLength(1)
  })

  it('hides the bar when visible is false', () => {
    const wrapper = mount(ReaderZoomBar, {
      props: {
        visible: false,
        clarityLevel: 'off',
      },
    })

    expect(wrapper.find('.reader-zoom-bar').exists()).toBe(false)
  })

  it('renders 3-level clarity controls with accessible semantics and emits update:clarityLevel', async () => {
    const wrapper = mount(ReaderZoomBar, {
      props: {
        clarityLevel: 'off',
      },
    })

    const group = wrapper.find('[role="group"]')
    expect(group.exists()).toBe(true)
    expect(group.attributes('aria-label')).toBe('画页清晰度增强')

    const buttons = group.findAll('button.zoom-clarity-btn')
    expect(buttons).toHaveLength(3)
    expect(buttons.map((b) => b.text())).toEqual(['关', '柔和', '清晰'])

    for (const btn of buttons) {
      expect(btn.attributes('type')).toBe('button')
    }

    expect(buttons[0]!.attributes('aria-pressed')).toBe('true')
    expect(buttons[1]!.attributes('aria-pressed')).toBe('false')
    expect(buttons[2]!.attributes('aria-pressed')).toBe('false')

    // Clicking the already-active option does not emit a redundant event
    await buttons[0]!.trigger('click')
    expect(wrapper.emitted('update:clarityLevel')).toBeUndefined()

    // Clicking soft and sharp emits the selected levels
    await buttons[1]!.trigger('click')
    await buttons[2]!.trigger('click')
    expect(wrapper.emitted('update:clarityLevel')).toEqual([['soft'], ['sharp']])

    // Reflecting updated prop switches aria-pressed accurately
    await wrapper.setProps({ clarityLevel: 'sharp' } as Record<string, unknown>)
    expect(buttons[0]!.attributes('aria-pressed')).toBe('false')
    expect(buttons[1]!.attributes('aria-pressed')).toBe('false')
    expect(buttons[2]!.attributes('aria-pressed')).toBe('true')

    // Switching back to off works
    await buttons[0]!.trigger('click')
    expect(wrapper.emitted('update:clarityLevel')?.at(-1)).toEqual(['off'])
  })

  it('shows subtle low-res indicator when pageWidth <= 900px and hides when > 900px or unknown', async () => {
    const wrapper = mount(ReaderZoomBar, {
      props: {
        clarityLevel: 'off',
        pageWidth: 720,
      },
    })

    const badge = wrapper.find('.zoom-low-res-badge')
    expect(badge.exists()).toBe(true)
    expect(badge.attributes('role')).toBe('status')
    expect(badge.attributes('title')).toContain('可开启画页清晰度增强')
    expect(badge.text()).toContain('低清原图')
    expect(badge.text()).toContain('720px')
    expect(wrapper.findComponent({ name: 'IconInfo' }).exists()).toBe(true)

    // When clarity is already enabled, tooltip reflects active state truthfully
    await wrapper.setProps({ clarityLevel: 'soft' } as Record<string, unknown>)
    expect(wrapper.find('.zoom-low-res-badge').attributes('title')).toContain(
      '已启用画页清晰度增强',
    )

    // Boundary: exact threshold 900px is still considered low-res
    await wrapper.setProps({ pageWidth: 900 } as Record<string, unknown>)
    expect(wrapper.find('.zoom-low-res-badge').exists()).toBe(true)
    expect(wrapper.find('.zoom-low-res-badge').text()).toContain('900px')

    // Just above threshold (901px) hides the indicator
    await wrapper.setProps({ pageWidth: 901 } as Record<string, unknown>)
    expect(wrapper.find('.zoom-low-res-badge').exists()).toBe(false)

    // Unknown / missing / invalid widths hide the indicator
    await wrapper.setProps({ pageWidth: null } as Record<string, unknown>)
    expect(wrapper.find('.zoom-low-res-badge').exists()).toBe(false)

    await wrapper.setProps({ pageWidth: undefined } as Record<string, unknown>)
    expect(wrapper.find('.zoom-low-res-badge').exists()).toBe(false)

    await wrapper.setProps({ pageWidth: 0 } as Record<string, unknown>)
    expect(wrapper.find('.zoom-low-res-badge').exists()).toBe(false)
  })

  it('respects explicit isLowResPage prop override when provided', async () => {
    const wrapper = mount(ReaderZoomBar, {
      props: {
        clarityLevel: 'soft',
        isLowResPage: true,
        pageWidth: null,
      },
    })

    const badge = wrapper.find('.zoom-low-res-badge')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toContain('低清原图')
    expect(wrapper.find('.zoom-low-res-width').exists()).toBe(false)

    await wrapper.setProps({ isLowResPage: false, pageWidth: 640 } as Record<string, unknown>)
    expect(wrapper.find('.zoom-low-res-badge').exists()).toBe(false)
  })
})
