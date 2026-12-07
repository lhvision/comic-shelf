import { describe, it, expect } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import AmbientWatermark from '@/components/AmbientWatermark.vue'

describe('AmbientWatermark.vue', () => {
  it('renders page variant in deferred pending state until idle task runs', () => {
    const wrapper = mount(AmbientWatermark)
    expect(wrapper.classes()).toContain('ambient-watermark')
    expect(wrapper.classes()).toContain('is-page')
    expect(wrapper.classes()).toContain('is-pending')
    expect(wrapper.attributes('aria-hidden')).toBe('true')
    expect(wrapper.attributes('style')).toBeUndefined()
    expect(wrapper.find('img').exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders modal variant immediately with inline background-image', () => {
    const wrapper = mount(AmbientWatermark, {
      props: {
        variant: 'modal',
        src: '/loading-2.avif',
      },
    })
    expect(wrapper.classes()).toContain('is-modal')
    expect(wrapper.classes()).not.toContain('is-pending')
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.attributes('style')).toContain('/loading-2.avif')
    wrapper.unmount()
  })
})
