import { describe, it, expect } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import SearchCommandMenu from '@/components/library/SearchCommandMenu.vue'
import SearchHistoryMenu from '@/components/library/SearchHistoryMenu.vue'
import { AVAILABLE_COMMANDS } from '@/composables/useSearchCommands'

describe('SearchCommandMenu.vue', () => {
  it('does not render popover when open is false', () => {
    const wrapper = mount(SearchCommandMenu, {
      props: {
        open: false,
        commands: AVAILABLE_COMMANDS,
        focusedIndex: 0,
      },
    })

    expect(wrapper.find('.command-menu-popover').exists()).toBe(false)
  })

  it('renders popover with listbox role and commands when open is true', () => {
    const wrapper = mount(SearchCommandMenu, {
      props: {
        open: true,
        commands: AVAILABLE_COMMANDS,
        focusedIndex: 1,
      },
    })

    expect(wrapper.find('.command-menu-popover').exists()).toBe(true)
    expect(wrapper.find('.header-title').text()).toBe('快捷指令选单')

    const listbox = wrapper.find('[role="listbox"]')
    expect(listbox.exists()).toBe(true)

    const items = wrapper.findAll('.menu-item')
    expect(items.length).toBe(AVAILABLE_COMMANDS.length)

    // Verify focused index highlight
    expect(items[1]?.classes()).toContain('is-focused')
    expect(items[1]?.attributes('aria-selected')).toBe('true')
    expect(items[0]?.classes()).not.toContain('is-focused')
    expect(items[0]?.attributes('aria-selected')).toBe('false')
  })

  it('emits select event on item click', async () => {
    const wrapper = mount(SearchCommandMenu, {
      props: {
        open: true,
        commands: AVAILABLE_COMMANDS,
        focusedIndex: 0,
      },
    })

    const firstItem = wrapper.findAll('.menu-item')[0]
    await firstItem?.trigger('click')

    expect(wrapper.emitted('select')).toBeTruthy()
    expect(wrapper.emitted('select')?.[0]?.[0]).toEqual(AVAILABLE_COMMANDS[0])
  })

  it('emits update:focusedIndex on mouseenter', async () => {
    const wrapper = mount(SearchCommandMenu, {
      props: {
        open: true,
        commands: AVAILABLE_COMMANDS,
        focusedIndex: 0,
      },
    })

    const secondItem = wrapper.findAll('.menu-item')[1]
    await secondItem?.trigger('mouseenter')

    expect(wrapper.emitted('update:focusedIndex')).toBeTruthy()
    expect(wrapper.emitted('update:focusedIndex')?.[0]?.[0]).toBe(1)
  })

  it('survives the menu unmounting while the focus watcher is awaiting nextTick', async () => {
    // 复现「点随机一本就炸」：selectCommand 在同一次更新里既把 open 置 false 又把
    // focusedIndex 重置为 0。watcher 在 DOM 卸载前被唤醒，若它在 await 之后才取的
    // ref 是 null，就会抛 Cannot read properties of null (reading 'querySelector')。
    // watcher 抛的是浮动 promise，只被 vitest 兜住、不会让本用例变红，故显式捕获断言。
    const rejections: unknown[] = []
    const collect = (err: unknown) => rejections.push(err)
    process.on('unhandledRejection', collect)

    try {
      const wrapper = mount(SearchCommandMenu, {
        props: {
          open: true,
          commands: AVAILABLE_COMMANDS,
          focusedIndex: 3,
        },
      })

      await wrapper.setProps({ open: false, focusedIndex: 0 } as Record<string, unknown>)
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(wrapper.find('.command-menu-popover').exists()).toBe(false)
      expect(rejections).toEqual([])
    } finally {
      process.off('unhandledRejection', collect)
    }
  })

  it('renders empty message when commands list is empty', () => {
    const wrapper = mount(SearchCommandMenu, {
      props: {
        open: true,
        commands: [],
        focusedIndex: 0,
      },
    })

    expect(wrapper.find('.menu-empty').exists()).toBe(true)
    expect(wrapper.find('.menu-empty').text()).toBe('未找到匹配的快捷指令')
  })
})

describe('SearchHistoryMenu.vue', () => {
  const sampleHistory = [
    { id: 'h1', query: '测试漫画', command: null, timestamp: 1700000000000 },
    { id: 'h2', query: '经典台词', command: 'dialogue' as const, timestamp: 1700000001000 },
  ]

  it('keeps tabindex="-1" on AppButton actions and stops click propagation on delete', async () => {
    const wrapper = mount(SearchHistoryMenu, {
      props: {
        open: true,
        history: sampleHistory,
        focusedIndex: 0,
      },
    })

    const clearBtn = wrapper.find('.clear-all-btn')
    expect(clearBtn.exists()).toBe(true)
    expect(clearBtn.classes()).toContain('btn-text')
    expect(clearBtn.attributes('tabindex')).toBe('-1')

    const deleteBtns = wrapper.findAll('.delete-btn')
    expect(deleteBtns.length).toBe(2)
    expect(deleteBtns[0]?.classes()).toContain('btn-text')
    expect(deleteBtns[0]?.classes()).toContain('btn-shape-square')
    expect(deleteBtns[0]?.attributes('tabindex')).toBe('-1')

    const deleteMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    deleteBtns[0]?.element.dispatchEvent(deleteMouseDown)
    expect(deleteMouseDown.defaultPrevented).toBe(true)

    await deleteBtns[0]?.trigger('click')
    expect(wrapper.emitted('remove')?.[0]).toEqual(['h1'])
    expect(wrapper.emitted('select')).toBeUndefined()

    const clearMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    clearBtn.element.dispatchEvent(clearMouseDown)
    expect(clearMouseDown.defaultPrevented).toBe(true)

    await clearBtn.trigger('click')
    expect(wrapper.emitted('clear')).toBeTruthy()
  })
})
