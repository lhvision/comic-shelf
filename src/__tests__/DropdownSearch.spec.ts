import { describe, expect, it } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import AppDropdown from '@/components/AppDropdown.vue'
import {
  buildChapterDropdownOptions,
  filterChapterDropdownOptions,
  filterChapterItems,
} from '@/utils/chapterSearch'
import type { DropdownOption } from '@/types'

function buildChapterOptions(count: number): DropdownOption<string>[] {
  return Array.from({ length: count }, (_, idx) => {
    const num = idx + 1
    return {
      key: `ch-${num}`,
      label: `第 ${num} 话：章节标题 ${num}`,
      hint: `当前 ${10 + (num % 20)} 页`,
    }
  })
}

describe('filterChapterItems', () => {
  it('places exact ordinal match ahead of substring matches for numeric and 第N话 queries', () => {
    const chapters = [
      { id: '1', index: 1, title: '序章' },
      { id: '12', index: 12, title: '决战前夜' },
      { id: '112', index: 112, title: '回响' },
      { id: '120', index: 120, title: '终章' },
    ]

    const byNumber = filterChapterItems(chapters, '12', (c) => c)
    expect(byNumber.map((c) => c.index)).toEqual([12, 112, 120])

    const byChinese = filterChapterItems(chapters, '第 12 话', (c) => c)
    expect(byChinese[0]?.index).toBe(12)

    const byTitle = filterChapterItems(chapters, '决战', (c) => c)
    expect(byTitle.map((c) => c.id)).toEqual(['12'])
  })

  it('builds chapter dropdown options with page hints and filters them by chapter ordinal', () => {
    const chapters = [
      { id: 'ch-1', index: 1, title: '序章', page_count: 10 },
      { id: 'ch-12', index: 12, title: '决战前夜', page_count: 24 },
    ]
    const options = buildChapterDropdownOptions(chapters, '现有')
    expect(options).toEqual([
      { key: 'ch-1', label: '第 1 话：序章', hint: '现有 10 页' },
      { key: 'ch-12', label: '第 12 话：决战前夜', hint: '现有 24 页' },
    ])

    expect(
      filterChapterDropdownOptions(chapters, options, '12').map((option) => option.key),
    ).toEqual(['ch-12'])
    expect(buildChapterDropdownOptions(undefined, '当前')).toEqual([])
  })
})

describe('AppDropdown searchable & render window', () => {
  it('hides search input when option count is at or below threshold', () => {
    const wrapper = mount(AppDropdown, {
      props: {
        modelValue: 'ch-1',
        options: buildChapterOptions(8),
        searchable: true,
      },
    })

    expect(wrapper.find('.dropdown-search-input').exists()).toBe(false)
  })

  it('truncates long lists around selected item, supports search filtering and expandAll', async () => {
    const options = buildChapterOptions(120)
    const wrapper = mount(AppDropdown, {
      props: {
        modelValue: 'ch-95',
        options,
        searchable: true,
      },
    })

    expect(wrapper.find('.dropdown-search-input').exists()).toBe(true)
    expect(wrapper.findAll('.dropdown-item')).toHaveLength(60)
    expect(wrapper.find('.dropdown-options-list').classes()).toContain('is-deferred')
    expect(wrapper.find('.dropdown-item.is-selected').text()).toContain('第 95 话')
    expect(wrapper.find('.dropdown-truncate-footer').text()).toContain('还有 60 项未显示')

    // 输入关键词过滤
    const input = wrapper.find('.dropdown-search-input')
    await input.setValue('第 95 话')
    await nextTick()
    expect(wrapper.findAll('.dropdown-item')).toHaveLength(1)
    expect(wrapper.find('.dropdown-truncate-footer').exists()).toBe(false)

    // 空状态
    await input.setValue('不存在的章节XYZ')
    await nextTick()
    expect(wrapper.findAll('.dropdown-item')).toHaveLength(0)
    expect(wrapper.find('.dropdown-empty').exists()).toBe(true)

    // 清空并展开全部
    await input.setValue('')
    await nextTick()
    await wrapper.find('.dropdown-expand-btn').trigger('click')
    await nextTick()
    expect(wrapper.findAll('.dropdown-item')).toHaveLength(120)
    expect(wrapper.find('.dropdown-truncate-footer').exists()).toBe(false)
  })

  it('preserves Home/End inside search input and links aria-activedescendant', async () => {
    const wrapper = mount(AppDropdown, {
      props: {
        modelValue: 'ch-3',
        options: buildChapterOptions(20),
        searchable: true,
      },
    })

    const input = wrapper.find('.dropdown-search-input')
    const initialActiveId = input.attributes('aria-activedescendant')
    expect(initialActiveId).toBeTruthy()
    expect(wrapper.find(`#${initialActiveId}`).text()).toContain('第 3 话')

    // Home 不应把列表高亮跳回第一项
    await input.trigger('keydown', { key: 'Home' })
    await nextTick()
    expect(input.attributes('aria-activedescendant')).toBe(initialActiveId)

    // ArrowDown 应联动更新 aria-activedescendant
    await input.trigger('keydown', { key: 'ArrowDown' })
    await nextTick()
    const nextActiveId = input.attributes('aria-activedescendant')
    expect(nextActiveId).not.toBe(initialActiveId)
    expect(wrapper.find(`#${nextActiveId}`).text()).toContain('第 4 话')
  })

  it('moves DOM focus to active option in non-search mode, avoids invalid trigger activedescendant, and hides separator from a11y tree', async () => {
    const options: DropdownOption<string>[] = [
      { key: 'a', label: '第一项' },
      { key: 'sep', label: '', separator: true },
      { key: 'b', label: '第二项' },
    ]
    const wrapper = mount(AppDropdown, {
      props: {
        modelValue: 'a',
        options,
      },
      attachTo: document.body,
    })

    const trigger = wrapper.find('.dropdown-trigger')
    await trigger.trigger('keydown', { key: 'ArrowDown' })
    await nextTick()

    expect(trigger.attributes('aria-expanded')).toBe('true')
    expect(trigger.attributes('aria-activedescendant')).toBeUndefined()
    expect(wrapper.find('hr.dropdown-divider').attributes('aria-hidden')).toBe('true')

    const firstActive = wrapper.find('[data-active="true"]')
    expect(firstActive.text()).toContain('第一项')
    expect(firstActive.attributes('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(firstActive.element)

    await firstActive.trigger('keydown', { key: 'ArrowDown' })
    await nextTick()
    const secondActive = wrapper.find('[data-active="true"]')
    expect(secondActive.text()).toContain('第二项')
    expect(document.activeElement).toBe(secondActive.element)

    wrapper.unmount()
  })

  it('applies custom filterOptions getter without treating callback as a getter', async () => {
    const wrapper = mount(AppDropdown, {
      props: {
        modelValue: 'ch-1',
        options: buildChapterOptions(20),
        searchable: true,
        filterOptions: (options: DropdownOption<string | number>[]) => options.slice(0, 2),
      },
      attachTo: document.body,
    })

    const input = wrapper.find('.dropdown-search-input')
    await input.setValue('任意关键词')
    await nextTick()
    expect(wrapper.findAll('.dropdown-item')).toHaveLength(2)

    wrapper.unmount()
  })

  it('places listbox role on options container outside combobox and keeps expand button keyboard-accessible', async () => {
    const wrapper = mount(AppDropdown, {
      props: {
        modelValue: 'ch-1',
        options: buildChapterOptions(80),
        searchable: true,
      },
    })

    const panel = wrapper.find('.dropdown-menu-panel')
    const optionsList = wrapper.find('.dropdown-options-list')
    const input = wrapper.find('.dropdown-search-input')
    const expandBtn = wrapper.find('.dropdown-expand-btn')

    // role="listbox" 位于选项容器而非外层面板，combobox 通过 aria-controls 指向同级 listbox
    expect(panel.attributes('role')).toBeUndefined()
    expect(optionsList.attributes('role')).toBe('listbox')
    expect(input.attributes('aria-controls')).toBe(optionsList.attributes('id'))

    // 搜索态下选项设为 tabindex="-1"，使 Tab 可从搜索框直达「展开全部」按钮
    expect(wrapper.find('.dropdown-item').attributes('tabindex')).toBe('-1')

    // 打开面板后，聚焦「展开全部」按钮按 Enter 时不应被面板拦截为选中当前高亮项
    await wrapper.find('.dropdown-trigger').trigger('keydown', { key: 'Enter' })
    await nextTick()
    const enterEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    })
    expandBtn.element.dispatchEvent(enterEvent)
    expect(enterEvent.defaultPrevented).toBe(false)
    expect(wrapper.emitted('select')).toBeUndefined()
  })
})
