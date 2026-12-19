import { describe, it, expect, beforeEach, vi } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { createTestPinia } from './testUtils'
import { useLibraryStore } from '@/stores/library'
import TagManager from '@/components/form/TagManager.vue'

describe('TagManager', () => {
  beforeEach(() => {
    setActivePinia(createTestPinia())
  })

  it('renders initial tags', () => {
    const wrapper = mount(TagManager, {
      props: {
        modelValue: ['全彩', 'Live2D'],
      },
    })
    const chips = wrapper.findAll('.tag-chip__text')
    expect(chips.length).toBe(2)
    expect(chips[0]!.text()).toBe('全彩')
    expect(chips[1]!.text()).toBe('Live2D')
  })

  it('removes tag on click delete', async () => {
    const wrapper = mount(TagManager, {
      props: {
        modelValue: ['全彩', 'Live2D'],
      },
    })
    const delBtns = wrapper.findAll('.tag-chip__del')
    await delBtns[0]!.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeTruthy()
    expect(wrapper.emitted('update:modelValue')![0]![0]).toEqual(['Live2D'])
  })

  it('adds new tag on enter', async () => {
    const wrapper = mount(TagManager, {
      props: {
        modelValue: ['全彩'],
      },
    })
    const input = wrapper.find('.tag-input-box')
    await input.setValue('精选')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')).toBeTruthy()
    expect(wrapper.emitted('update:modelValue')![0]![0]).toEqual(['全彩', '精选'])
  })

  it('ignores Enter and Space during IME composition', async () => {
    const wrapper = mount(TagManager, {
      props: {
        modelValue: ['全彩'],
      },
    })
    const input = wrapper.find('.tag-input-box')
    await input.setValue('tongren')
    await input.trigger('keydown', { key: 'Enter', isComposing: true })
    await input.trigger('keydown', { key: ' ', isComposing: true })
    await input.trigger('keydown', { key: 'Enter', keyCode: 229 })
    expect(wrapper.emitted('update:modelValue')).toBeFalsy()
  })

  it('displays popular tags from store.facets.top_tags when available', () => {
    const store = useLibraryStore()
    store.facets = {
      stats: { total_books: 10, total_pages: 100, cached_pages: 50 },
      top_tags: [
        ['全彩', 5],
        ['纯爱', 4],
        ['同人', 3],
      ],
    }
    const wrapper = mount(TagManager, {
      props: {
        modelValue: ['全彩'],
      },
    })
    const popularChips = wrapper.findAll('.popular-chips .chip')
    expect(popularChips.length).toBe(2)
    expect(popularChips[0]!.text()).toContain('纯爱')
    expect(popularChips[1]!.text()).toContain('同人')
  })

  it('safely handles empty/undefined modelValue and calls loadFacets with source', () => {
    const store = useLibraryStore()
    store.facets = null
    const loadSpy = vi.spyOn(store, 'loadFacets').mockResolvedValue()
    const wrapper = mount(TagManager, {
      props: {
        source: 'local',
      },
    })
    expect(loadSpy).toHaveBeenCalledWith('local')
    expect(wrapper.findAll('.tag-chip').length).toBe(0)
  })
})
