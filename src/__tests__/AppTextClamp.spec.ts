import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import AppTextClamp from '@/components/AppTextClamp.vue'

describe('AppTextClamp', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('renders customized HTML tag with --_clamp-lines style variable', () => {
    const wrapper = mount(AppTextClamp, {
      props: {
        text: '测试超长标题内容',
        as: 'h2',
        lines: 2,
        mono: true,
      },
    })

    const heading = wrapper.find('h2.app-text-clamp')
    expect(heading.exists()).toBe(true)
    expect(heading.attributes('style')).toContain('--_clamp-lines: 2')
    expect(heading.classes()).toContain('is-mono')
    expect(heading.text()).toBe('测试超长标题内容')

    const fourLineWrapper = mount(AppTextClamp, {
      props: {
        text: '测试任意多行截断',
        lines: 4,
      },
    })
    expect(fourLineWrapper.find('.app-text-clamp').attributes('style')).toContain(
      '--_clamp-lines: 4',
    )
  })

  it('keeps tooltip disabled when element has no overflow', async () => {
    const wrapper = mount(AppTextClamp, {
      props: {
        text: '短文本',
        lines: 1,
      },
    })

    const clampEl = wrapper.find('.app-text-clamp')
    // 模拟无溢出尺寸
    Object.defineProperty(clampEl.element, 'scrollHeight', { value: 20, configurable: true })
    Object.defineProperty(clampEl.element, 'clientHeight', { value: 20, configurable: true })
    Object.defineProperty(clampEl.element, 'scrollWidth', { value: 60, configurable: true })
    Object.defineProperty(clampEl.element, 'clientWidth', { value: 100, configurable: true })

    await clampEl.trigger('pointerenter')
    await nextTick()

    expect(clampEl.classes()).not.toContain('is-truncated')
    // Tooltip tip 元素在 lazy 且 disabled 状态下不挂载
    const tip = wrapper.find('.tooltip__tip')
    expect(tip.exists()).toBe(false)
  })

  it('activates truncated state and lazy mounts tooltip when overflow is detected on pointerenter', async () => {
    const wrapper = mount(AppTextClamp, {
      props: {
        text: '非常非常长的多作者或者角色列表超长文本内容',
        lines: 1,
        tooltipWidth: '26rem',
      },
    })

    const clampEl = wrapper.find('.app-text-clamp')
    // 模拟宽度溢出
    Object.defineProperty(clampEl.element, 'scrollHeight', { value: 20, configurable: true })
    Object.defineProperty(clampEl.element, 'clientHeight', { value: 20, configurable: true })
    Object.defineProperty(clampEl.element, 'scrollWidth', { value: 350, configurable: true })
    Object.defineProperty(clampEl.element, 'clientWidth', { value: 150, configurable: true })

    await clampEl.trigger('pointerenter')
    await nextTick()

    expect(clampEl.classes()).toContain('is-truncated')

    // 触发 tooltip-wrapper 的 mouseenter
    await wrapper.find('.tooltip-wrapper').trigger('mouseenter')
    vi.advanceTimersByTime(150)
    await nextTick()

    const tip = wrapper.find('.tooltip__tip')
    expect(tip.exists()).toBe(true)
    expect(tip.text()).toBe('非常非常长的多作者或者角色列表超长文本内容')
  })

  it('respects disabled prop and suppresses tooltip', async () => {
    const wrapper = mount(AppTextClamp, {
      props: {
        text: '强制禁用提示的超长文本',
        lines: 1,
        disabled: true,
      },
    })

    const clampEl = wrapper.find('.app-text-clamp')
    expect(clampEl.attributes('style')).toContain('--_clamp-lines: 1')
    Object.defineProperty(clampEl.element, 'scrollWidth', { value: 300, configurable: true })
    Object.defineProperty(clampEl.element, 'clientWidth', { value: 100, configurable: true })

    await clampEl.trigger('pointerenter')
    await nextTick()

    expect(clampEl.classes()).not.toContain('is-truncated')
    expect(wrapper.find('.tooltip__tip').exists()).toBe(false)
  })

  it('does not access scrollHeight or clientHeight during initial mount (zero forced reflow)', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(50)
    try {
      mount(AppTextClamp, {
        props: {
          text: '这是一段很长的文本',
          lines: 1,
        },
      })
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('activates tooltip when delay is 0', async () => {
    const wrapper = mount(AppTextClamp, {
      props: {
        text: '零延迟超长文本提示内容',
        lines: 1,
        delay: 0,
      },
    })

    const clampEl = wrapper.find('.app-text-clamp')
    expect(clampEl.attributes('style')).toContain('--_clamp-lines: 1')
    Object.defineProperty(clampEl.element, 'scrollWidth', { value: 300, configurable: true })
    Object.defineProperty(clampEl.element, 'clientWidth', { value: 100, configurable: true })

    await clampEl.trigger('pointerenter')
    await wrapper.find('.tooltip-wrapper').trigger('mouseenter')
    vi.advanceTimersByTime(0)
    await nextTick()

    const tip = wrapper.find('.tooltip__tip')
    expect(tip.exists()).toBe(true)
    expect(tip.text()).toBe('零延迟超长文本提示内容')
  })

  it('triggers tooltip on touchstart on mobile devices', async () => {
    const wrapper = mount(AppTextClamp, {
      props: {
        text: '移动端触碰测试文本内容',
        lines: 1,
        delay: 50,
      },
    })

    const clampEl = wrapper.find('.app-text-clamp')
    expect(clampEl.attributes('style')).toContain('--_clamp-lines: 1')
    Object.defineProperty(clampEl.element, 'scrollWidth', { value: 300, configurable: true })
    Object.defineProperty(clampEl.element, 'clientWidth', { value: 100, configurable: true })

    await clampEl.trigger('touchstart')
    vi.advanceTimersByTime(50)
    await nextTick()

    const tip = wrapper.find('.tooltip__tip')
    expect(tip.exists()).toBe(true)
    expect(tip.text()).toBe('移动端触碰测试文本内容')
  })

  it('does not falsely mark multi-line text as truncated when only horizontal scrollWidth exceeds clientWidth', async () => {
    const wrapper = mount(AppTextClamp, {
      props: {
        text: '这是一段两行文本，排版正常且未发生截断',
        lines: 2,
      },
    })

    const clampEl = wrapper.find('.app-text-clamp')
    // 模拟多行文本未纵向溢出，但由于换行导致整体 scrollWidth > clientWidth（Chromium 常见行为）
    Object.defineProperty(clampEl.element, 'scrollHeight', { value: 40, configurable: true })
    Object.defineProperty(clampEl.element, 'clientHeight', { value: 40, configurable: true })
    Object.defineProperty(clampEl.element, 'scrollWidth', { value: 320, configurable: true })
    Object.defineProperty(clampEl.element, 'clientWidth', { value: 200, configurable: true })

    await clampEl.trigger('pointerenter')
    await nextTick()

    expect(clampEl.classes()).not.toContain('is-truncated')
  })

  it('marks multi-line text as truncated when vertical scrollHeight exceeds clientHeight', async () => {
    const wrapper = mount(AppTextClamp, {
      props: {
        text: '这是一段超长文本，真实发生纵向溢出并被截断打点',
        lines: 2,
      },
    })

    const clampEl = wrapper.find('.app-text-clamp')
    // 模拟纵向溢出（scrollHeight > clientHeight + 1）
    Object.defineProperty(clampEl.element, 'scrollHeight', { value: 70, configurable: true })
    Object.defineProperty(clampEl.element, 'clientHeight', { value: 40, configurable: true })

    await clampEl.trigger('pointerenter')
    await nextTick()

    expect(clampEl.classes()).toContain('is-truncated')
  })

  it('opens tooltip on first focusin before disabled prop propagates and does not double-trigger touchstart', async () => {
    const wrapper = mount(AppTextClamp, {
      props: {
        text: '首次键盘聚焦也能立即唤起气泡的超长文本',
        lines: 1,
        delay: 40,
      },
    })

    const clampEl = wrapper.find('.app-text-clamp')
    Object.defineProperty(clampEl.element, 'scrollHeight', { value: 20, configurable: true })
    Object.defineProperty(clampEl.element, 'clientHeight', { value: 20, configurable: true })
    Object.defineProperty(clampEl.element, 'scrollWidth', { value: 320, configurable: true })
    Object.defineProperty(clampEl.element, 'clientWidth', { value: 120, configurable: true })

    // First focusin when isTruncated starts false must still schedule tooltip after prop sync
    await clampEl.trigger('focusin')
    await nextTick()
    vi.advanceTimersByTime(40)
    await nextTick()

    const tip = wrapper.find('.tooltip__tip')
    expect(tip.exists()).toBe(true)
    expect(tip.classes()).toContain('is-visible')

    // Single touchstart on clamped text must fire only once (no duplicate listener on AppTooltip wrapper)
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    await clampEl.trigger('touchstart')
    await nextTick()
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1)
  })
})
