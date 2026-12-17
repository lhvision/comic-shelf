import { describe, it, expect } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import CacheProgress from '@/components/CacheProgress.vue'
import cacheProgressSource from '@/components/CacheProgress.vue?raw'
import chapterCardSource from '@/components/detail/ChapterCard.vue?raw'

describe('CacheProgress component', () => {
  it('renders progressbar with accessible name and correct aria values', () => {
    const wrapper = mount(CacheProgress, {
      props: {
        cached: 50,
        total: 100,
      },
    })

    const track = wrapper.find('[role="progressbar"]')
    expect(track.exists()).toBe(true)
    expect(track.attributes('aria-label')).toBe('已存档 50%')
    expect(track.attributes('aria-valuemin')).toBe('0')
    expect(track.attributes('aria-valuemax')).toBe('100')
    expect(track.attributes('aria-valuenow')).toBe('50')
    expect(track.attributes('aria-valuetext')).toBe('已存档 50%')
  })

  it('renders running state with accessible label and breathing dot', () => {
    const wrapper = mount(CacheProgress, {
      props: {
        cached: 30,
        total: 100,
        running: true,
      },
    })

    const track = wrapper.find('[role="progressbar"]')
    expect(track.attributes('aria-label')).toBe('存档中 30%')
    expect(wrapper.find('.cache-progress__dot').exists()).toBe(true)
    expect(wrapper.classes()).toContain('is-running')
  })

  it('renders 100% complete state correctly', () => {
    const wrapper = mount(CacheProgress, {
      props: {
        cached: 100,
        total: 100,
      },
    })

    const track = wrapper.find('[role="progressbar"]')
    expect(track.attributes('aria-label')).toBe('已存档 100%')
    expect(wrapper.classes()).toContain('is-complete')
  })

  it('clamps negative or out-of-bound cached values within 0% to 100%', () => {
    const negativeWrapper = mount(CacheProgress, {
      props: {
        cached: -10,
        total: 100,
      },
    })
    const negativeTrack = negativeWrapper.find('[role="progressbar"]')
    expect(negativeTrack.attributes('aria-valuenow')).toBe('0')
    expect(negativeTrack.attributes('aria-label')).toBe('已存档 0%')

    const overflowWrapper = mount(CacheProgress, {
      props: {
        cached: 150,
        total: 100,
      },
    })
    const overflowTrack = overflowWrapper.find('[role="progressbar"]')
    expect(overflowTrack.attributes('aria-valuenow')).toBe('100')
    expect(overflowTrack.attributes('aria-label')).toBe('已存档 100%')
  })

  it('enforces non-terminal clamp: clamps 207/208 to 99% instead of 100%', () => {
    const wrapper = mount(CacheProgress, {
      props: {
        cached: 207,
        total: 208,
      },
    })
    const track = wrapper.find('[role="progressbar"]')
    expect(track.attributes('aria-valuenow')).toBe('99')
    expect(track.attributes('aria-label')).toBe('已存档 99%')
    expect(wrapper.classes()).not.toContain('is-complete')
  })

  it('guards against flex intrinsic sizing collapse inside ChapterCard actions and keeps circular button sizing', () => {
    expect(cacheProgressSource).toContain('width: 6.5rem;')
    expect(cacheProgressSource).toContain('min-width: 0;')
    expect(cacheProgressSource).not.toContain('min-width: min(6.5rem, 100%);')
    expect(chapterCardSource).toContain('--btn-size: 1.5rem;')
    expect(chapterCardSource).toContain('grid-template-columns: minmax(0, 1fr);')
  })
})
