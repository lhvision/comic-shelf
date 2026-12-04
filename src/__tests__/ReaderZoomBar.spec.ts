import { describe, it, expect, beforeEach } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import ReaderZoomBar from '@/components/reader/ReaderZoomBar.vue'
import { useZoomClarity } from '@/composables/useZoomClarity'

describe('ReaderZoomBar', () => {
  beforeEach(() => {
    const clarity = useZoomClarity()
    clarity.setAiUpscaleSupported(false)
    clarity.setAiUpscaleStatus('idle')
  })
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

  it('completely hides AI option when aiUpscaleSupported is false, falls back saved ai level to soft, and avoids AI text leaks', async () => {
    const wrapper = mount(ReaderZoomBar, {
      props: {
        clarityLevel: 'ai',
        aiUpscaleSupported: false,
        aiUpscaleStatus: 'processing',
        pageWidth: 720,
      },
    })

    const buttons = wrapper.findAll('button.zoom-clarity-btn')
    expect(buttons).toHaveLength(3)
    expect(buttons.map((b) => b.text())).toEqual(['关', '柔和', '清晰'])
    // Persisted 'ai' level on unsupported hardware highlights effective fallback '柔和' cleanly
    expect(buttons[0]!.attributes('aria-pressed')).toBe('false')
    expect(buttons[1]!.attributes('aria-pressed')).toBe('true')
    expect(buttons[2]!.attributes('aria-pressed')).toBe('false')

    expect(wrapper.findComponent({ name: 'IconUpscale' }).exists()).toBe(false)
    expect(wrapper.find('.zoom-ai-status').exists()).toBe(false)
    expect(wrapper.find('.zoom-ai-live').exists()).toBe(false)

    // Clicking the already-highlighted fallback '柔和' does not clobber stored 'ai' preference
    await buttons[1]!.trigger('click')
    expect(wrapper.emitted('update:clarityLevel')).toBeUndefined()

    // Persisted 'ai' must NOT leak AI wording into low-res badge tooltip on unsupported hardware
    const lowResTitle = wrapper.find('.zoom-low-res-badge').attributes('title')
    expect(lowResTitle).toContain('已启用画页清晰度增强')
    expect(lowResTitle).not.toContain('画页高清修复')
    expect(lowResTitle).not.toContain('AI')
  })

  it('appends unified 高清修复 option with IconUpscale when supported and emits update:clarityLevel', async () => {
    const wrapper = mount(ReaderZoomBar, {
      props: {
        clarityLevel: 'off',
        aiUpscaleSupported: true,
        pageWidth: 720,
      },
    })

    const group = wrapper.find('[role="group"]')
    expect(group.attributes('aria-label')).toBe('画页清晰度增强')

    const buttons = group.findAll('button.zoom-clarity-btn')
    expect(buttons).toHaveLength(4)
    expect(buttons.map((b) => b.text())).toEqual(['关', '柔和', '清晰', '高清修复'])

    const aiBtn = buttons[3]!
    expect(aiBtn.attributes('type')).toBe('button')
    expect(aiBtn.attributes('data-level')).toBe('ai')
    expect(aiBtn.attributes('aria-label')).toBe('画页高清修复')
    expect(aiBtn.attributes('aria-pressed')).toBe('false')
    expect(aiBtn.attributes('title')).toContain('本机离线 2× 细节重建')
    expect(aiBtn.attributes('title')).toContain('不联网')
    expect(aiBtn.attributes('title')).toContain('不改动书库数据')
    expect(aiBtn.findComponent({ name: 'IconUpscale' }).exists()).toBe(true)

    // Legacy split cluster / divider must not exist
    expect(wrapper.find('.zoom-ai-cluster').exists()).toBe(false)
    expect(wrapper.find('.zoom-bar-divider--ai').exists()).toBe(false)

    await aiBtn.trigger('click')
    expect(wrapper.emitted('update:clarityLevel')).toEqual([['ai']])

    await wrapper.setProps({ clarityLevel: 'ai' } as Record<string, unknown>)
    expect(aiBtn.attributes('aria-pressed')).toBe('true')
    expect(buttons[0]!.attributes('aria-pressed')).toBe('false')
    expect(wrapper.find('.zoom-low-res-badge').attributes('title')).toContain('已启用画页高清修复')

    // Clicking already-active AI option does not emit a redundant event
    await aiBtn.trigger('click')
    expect(wrapper.emitted('update:clarityLevel')).toEqual([['ai']])

    await buttons[0]!.trigger('click')
    expect(wrapper.emitted('update:clarityLevel')).toEqual([['ai'], ['off']])
  })

  it('shows subtle non-intrusive status feedback with persistent live region for downloading and processing states only', async () => {
    const wrapper = mount(ReaderZoomBar, {
      props: {
        clarityLevel: 'off',
        aiUpscaleSupported: true,
        aiUpscaleStatus: 'downloading',
        pageWidth: 720,
      },
    })

    // Live region is persistently mounted while supported (WCAG 4.1.3), and stays empty when clarityLevel !== 'ai'
    const liveRegion = wrapper.find('.zoom-ai-live')
    expect(liveRegion.exists()).toBe(true)
    expect(liveRegion.attributes('role')).toBe('status')
    expect(liveRegion.attributes('aria-live')).toBe('polite')
    expect(liveRegion.text()).toBe('')
    expect(wrapper.find('.zoom-ai-status').exists()).toBe(false)

    await wrapper.setProps({ clarityLevel: 'ai', aiUpscaleStatus: 'idle' } as Record<
      string,
      unknown
    >)
    expect(liveRegion.text()).toBe('')
    expect(wrapper.find('.zoom-ai-status').exists()).toBe(false)

    await wrapper.setProps({ aiUpscaleStatus: 'downloading' } as Record<string, unknown>)
    const dlStatus = wrapper.find('.zoom-ai-status')
    expect(dlStatus.exists()).toBe(true)
    expect(dlStatus.attributes('aria-hidden')).toBe('true')
    expect(dlStatus.attributes('data-status')).toBe('downloading')
    expect(dlStatus.text()).toContain('载入模型')
    expect(liveRegion.text()).toBe('画页高清修复：正在载入模型')

    await wrapper.setProps({ aiUpscaleStatus: 'processing' } as Record<string, unknown>)
    const procStatus = wrapper.find('.zoom-ai-status')
    expect(procStatus.exists()).toBe(true)
    expect(procStatus.attributes('data-status')).toBe('processing')
    expect(procStatus.text()).toContain('修复中')
    expect(liveRegion.text()).toBe('画页高清修复：修复中')

    await wrapper.setProps({ aiUpscaleStatus: 'ready' } as Record<string, unknown>)
    expect(wrapper.find('.zoom-ai-status').exists()).toBe(false)
    expect(liveRegion.text()).toBe('')

    await wrapper.setProps({ aiUpscaleStatus: 'fallback' } as Record<string, unknown>)
    expect(wrapper.find('.zoom-ai-status').exists()).toBe(false)
    expect(liveRegion.text()).toBe('')
    expect(wrapper.find('button[data-level="ai"]').attributes('title')).toContain('静默回退')
    const fallbackLowResTitle = wrapper.find('.zoom-low-res-badge').attributes('title')
    expect(fallbackLowResTitle).toContain('静默回退至画页清晰度增强')
    expect(fallbackLowResTitle).not.toContain('已启用画页高清修复')
  })

  it('reads global aiUpscaleSupported and aiUpscaleStatus from useZoomClarity when props are omitted', async () => {
    const clarity = useZoomClarity()
    clarity.setAiUpscaleSupported(true)
    clarity.setAiUpscaleStatus('processing')

    const wrapper = mount(ReaderZoomBar, {
      props: {
        clarityLevel: 'ai',
      },
    })

    expect(wrapper.findAll('button.zoom-clarity-btn')).toHaveLength(4)
    expect(wrapper.find('button[data-level="ai"]').exists()).toBe(true)
    expect(wrapper.find('.zoom-ai-status').text()).toContain('修复中')

    clarity.setAiUpscaleSupported(false)
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('button.zoom-clarity-btn')).toHaveLength(3)
    expect(wrapper.find('button[data-level="ai"]').exists()).toBe(false)
    expect(wrapper.find('button[data-level="soft"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('.zoom-ai-status').exists()).toBe(false)
  })
})
