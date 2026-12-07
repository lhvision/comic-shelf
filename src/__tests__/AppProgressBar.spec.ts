import { describe, it, expect } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import AppProgressBar from '@/components/AppProgressBar.vue'
import appProgressBarSource from '@/components/AppProgressBar.vue?raw'

describe('AppProgressBar.vue', () => {
  it('renders default progress bar with role and aria attributes', () => {
    const wrapper = mount(AppProgressBar, {
      props: {
        value: 50,
        max: 100,
        label: '加载进度',
      },
    })

    expect(wrapper.attributes('role')).toBe('progressbar')
    expect(wrapper.attributes('aria-valuenow')).toBe('50')
    expect(wrapper.attributes('aria-valuemin')).toBe('0')
    expect(wrapper.attributes('aria-valuemax')).toBe('100')
    expect(wrapper.attributes('aria-label')).toBe('加载进度')
    expect(wrapper.attributes('aria-valuetext')).toBe('50%')
    expect(wrapper.classes()).toContain('app-progress-bar--track')
    expect(wrapper.classes()).toContain('app-progress-bar--accent')
    expect(wrapper.attributes('style')).toContain('--progress: 0.5')
    expect(wrapper.attributes('style')).toContain('--percent: 50%')

    const fill = wrapper.find<HTMLElement>('.app-progress-bar__fill')
    expect(fill.exists()).toBe(true)
  })

  it('supports 0~1 progress prop directly', () => {
    const wrapper = mount(AppProgressBar, {
      props: {
        progress: 0.75,
      },
    })

    expect(wrapper.attributes('aria-valuenow')).toBe('75')
    expect(wrapper.attributes('style')).toContain('--progress: 0.75')
    expect(wrapper.attributes('style')).toContain('--value: 75')
  })

  it('clamps out-of-bounds negative and overflow values', () => {
    const negative = mount(AppProgressBar, {
      props: {
        value: -20,
        max: 100,
      },
    })
    expect(negative.attributes('aria-valuenow')).toBe('0')
    expect(negative.attributes('style')).toContain('--progress: 0')

    const overflow = mount(AppProgressBar, {
      props: {
        value: 120,
        max: 100,
      },
    })
    expect(overflow.attributes('aria-valuenow')).toBe('100')
    expect(overflow.attributes('style')).toContain('--progress: 1')
  })

  it('renders variant and color classes correctly', () => {
    const wrapper = mount(AppProgressBar, {
      props: {
        value: 100,
        variant: 'gauge',
        color: 'success',
        animated: true,
      },
    })

    expect(wrapper.classes()).toContain('app-progress-bar--gauge')
    expect(wrapper.classes()).toContain('app-progress-bar--success')
    expect(wrapper.classes()).toContain('is-animated')
  })

  it('handles invert mode for RTL progression', () => {
    const wrapper = mount(AppProgressBar, {
      props: {
        progress: 0.4,
        invert: true,
      },
    })

    expect(wrapper.classes()).toContain('is-rtl')
    expect(wrapper.attributes('style')).toContain('--progress: 0.4')
  })

  it('handles indeterminate mode correctly without aria-valuenow', () => {
    const wrapper = mount(AppProgressBar, {
      props: {
        indeterminate: true,
        label: '正在处理…',
      },
    })

    expect(wrapper.classes()).toContain('is-indeterminate')
    expect(wrapper.attributes('aria-valuenow')).toBeUndefined()
    expect(wrapper.attributes('aria-valuetext')).toBe('正在加载…')
  })

  it('safely handles NaN and zero max without throwing or breaking CSS variables', () => {
    const wrapper = mount(AppProgressBar, {
      props: {
        value: Number.NaN,
        max: 0,
        progress: Number.NaN,
      },
    })

    expect(wrapper.attributes('aria-valuenow')).toBe('0')
    expect(wrapper.attributes('style')).toContain('--progress: 0')

    const directWithZeroMax = mount(AppProgressBar, {
      props: {
        progress: 0.2,
        max: 0,
      },
    })
    expect(directWithZeroMax.attributes('aria-valuenow')).toBe('20')
    expect(directWithZeroMax.attributes('style')).toContain('--progress: 0.2')
    expect(directWithZeroMax.attributes('style')).toContain('--value: 20')
    expect(directWithZeroMax.attributes('style')).toContain('--max: 100')
  })

  it('truncates CSS variable --progress to 4 decimal places avoiding IEEE 754 float noise', () => {
    const wrapper = mount(AppProgressBar, {
      props: {
        value: 44,
        max: 208,
      },
    })

    // 44 / 208 = 0.21153846153846154 -> 0.2115
    expect(wrapper.attributes('style')).toContain('--progress: 0.2115')
    expect(wrapper.attributes('style')).not.toContain('0.21153846153846154')
  })

  it('enforces non-terminal clamp (max 99%) when value < max, never falsely shows 100%', () => {
    const nearComplete = mount(AppProgressBar, {
      props: {
        value: 207,
        max: 208,
      },
    })

    // 207 / 208 = 0.99519... Must be 99%, NOT 100%
    expect(nearComplete.attributes('aria-valuenow')).toBe('99')
    expect(nearComplete.attributes('style')).toContain('--percent: 99%')
    expect(nearComplete.attributes('style')).toContain('--progress: 0.9952')

    const complete = mount(AppProgressBar, {
      props: {
        value: 208,
        max: 208,
      },
    })
    expect(complete.attributes('aria-valuenow')).toBe('100')
    expect(complete.attributes('style')).toContain('--percent: 100%')
    expect(complete.attributes('style')).toContain('--progress: 1')

    const nearCompleteFloat = mount(AppProgressBar, {
      props: {
        progress: 0.999,
      },
    })
    expect(nearCompleteFloat.attributes('aria-valuenow')).toBe('99')
    expect(nearCompleteFloat.attributes('style')).toContain('--percent: 99%')
  })

  it('declares scoped animation-name outside CSS if() so Vue rewrites @keyframes hashes cleanly', () => {
    const styleBlock = appProgressBarSource.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? ''
    const css = styleBlock.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).not.toMatch(/animation:\s*if\(/)
    expect(css).toContain('@media (prefers-reduced-motion: no-preference)')
    expect(css).toContain('animation-name: app-progress-shimmer;')
    expect(css).toContain('animation-name: app-progress-simulate;')
  })

  it('renders a static partial indicator for indeterminate bars under prefers-reduced-motion: reduce instead of 100% full', () => {
    const styleBlock = appProgressBarSource.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? ''
    const css = styleBlock.replace(/\/\*[\s\S]*?\*\//g, '')
    const reducedRule = css.match(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/,
    )
    expect(reducedRule).not.toBeNull()
    expect(reducedRule?.[1]).toContain('.app-progress-bar.is-indeterminate .app-progress-bar__fill')
    expect(reducedRule?.[1]).toContain('transform: scaleX(0.35);')
    expect(reducedRule?.[1]).toContain('opacity: 0.7;')
  })
})
