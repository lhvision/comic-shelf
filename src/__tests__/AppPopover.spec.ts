/**
 * @file AppPopover.spec.ts
 * @description 单元测试验证 AppPopover 弹出层组件在受控（defineModel / open）与非受控交互下的状态流转与事件派发契约。
 */

import { describe, it, expect, vi } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import AppPopover from '@/components/AppPopover.vue'
import appPopoverSource from '@/components/AppPopover.vue?raw'

describe('AppPopover component', () => {
  it('renders trigger slot and popover panel with correct classes', () => {
    const wrapper = mount(AppPopover, {
      props: {
        open: false,
        side: 'bottom',
        align: 'start',
      },
      slots: {
        default: '<button class="test-trigger">Trigger</button>',
        content: '<div class="test-content">Popover Content</div>',
      },
    })

    expect(wrapper.find('.test-trigger').exists()).toBe(true)
    const panel = wrapper.find('.app-popover-panel')
    expect(panel.exists()).toBe(true)
    expect(panel.find('.test-content').exists()).toBe(true)
    expect(panel.classes()).toContain('side-bottom')
    expect(panel.classes()).toContain('align-start')
    expect(panel.classes()).not.toContain('is-open')
  })

  it('synchronizes open state when controlled externally via props/v-model', async () => {
    const wrapper = mount(AppPopover, {
      props: {
        open: false,
      },
      slots: {
        default: '<button class="test-trigger">Trigger</button>',
        content: '<div class="test-content">Popover Content</div>',
      },
    })

    const panel = wrapper.find('.app-popover-panel')
    expect(panel.classes()).not.toContain('is-open')

    // 模拟外部响应式变量变更为 true (v-model:open)
    await wrapper.setProps({ open: true } as Record<string, unknown>)
    await nextTick()
    expect(panel.classes()).toContain('is-open')
    expect(wrapper.emitted('open')).toBeDefined()
    expect(wrapper.emitted('open')?.length).toBe(1)

    // 模拟外部响应式变量变更为 false
    await wrapper.setProps({ open: false } as Record<string, unknown>)
    expect(panel.classes()).not.toContain('is-open')
    expect(wrapper.emitted('close')).toBeDefined()
    expect(wrapper.emitted('close')?.length).toBe(1)
  })

  it('toggles open state when clicking trigger in click mode', async () => {
    const wrapper = mount(AppPopover, {
      props: {
        open: false,
        trigger: 'click',
      },
      slots: {
        default: '<button class="test-btn">Toggle</button>',
        content: '<div>Content</div>',
      },
    })

    const triggerWrap = wrapper.find('.app-popover-trigger')
    await triggerWrap.trigger('click')

    expect(wrapper.emitted('update:open')).toBeDefined()
    expect(wrapper.emitted('update:open')?.[0]).toEqual([true])
  })

  it('exposes imperative open, close, toggle, and isOpen methods', async () => {
    const wrapper = mount(AppPopover, {
      props: {
        open: false,
      },
      slots: {
        default: '<button class="test-btn">Trigger</button>',
        content: '<div>Content</div>',
      },
    })

    const vm = wrapper.vm as unknown as {
      open: () => void
      close: () => void
      toggle: () => void
      isOpen: boolean
    }

    expect(vm.isOpen).toBe(false)
    vm.open()
    await nextTick()
    expect(wrapper.emitted('update:open')?.[0]).toEqual([true])

    await wrapper.setProps({ open: true } as Record<string, unknown>)
    expect(vm.isOpen).toBe(true)

    vm.close()
    await nextTick()
    expect(wrapper.emitted('update:open')).toContainEqual([false])
  })

  it('withholds command props and refuses native open while disabled', async () => {
    const wrapper = mount(AppPopover, {
      props: {
        open: false,
        disabled: true,
      },
      slots: {
        default:
          '<template #default="{ commandProps }"><button class="invoker-btn" v-bind="commandProps">打开</button></template>',
        content: '<div>Content</div>',
      },
    })

    const invokerBtn = wrapper.find('.invoker-btn')
    expect(invokerBtn.attributes('commandfor')).toBeUndefined()
    expect(invokerBtn.attributes('command')).toBeUndefined()

    const panel = wrapper.find('.app-popover-panel')
    const openToggle = new Event('toggle')
    Object.defineProperty(openToggle, 'newState', { value: 'open' })
    panel.element.dispatchEvent(openToggle)
    await nextTick()
    expect(wrapper.emitted('update:open')).toBeUndefined()
    expect(panel.classes()).not.toContain('is-open')
  })

  it('uses logical CSS Anchor positioning without JS collision reflows', async () => {
    const wrapper = mount(AppPopover, {
      props: {
        open: false,
        side: 'top',
        align: 'end',
        arrow: true,
      },
      slots: {
        default: '<button class="test-btn">Trigger</button>',
        content: '<div>Content</div>',
      },
    })

    const trigger = wrapper.find('.app-popover-trigger')
    const panel = wrapper.find('.app-popover-panel')
    const rectSpy = vi.spyOn(trigger.element, 'getBoundingClientRect')

    await wrapper.setProps({ open: true } as Record<string, unknown>)
    await nextTick()

    expect(rectSpy).not.toHaveBeenCalled()
    expect(panel.attributes('data-side')).toBe('top')
    expect(panel.classes()).toContain('side-top')
    expect(panel.classes()).toContain('align-end')
    expect(panel.attributes('style')).toContain('--_pop-area: block-start span-inline-start')
    expect(panel.find('.app-popover-body').exists()).toBe(true)
    expect(appPopoverSource).not.toContain('updateActualSide')
    expect(appPopoverSource).not.toContain('onClickOutside')
    expect(appPopoverSource).not.toContain('--_pop-anchor')
    expect(appPopoverSource).not.toContain('anchor-name:')
    expect(appPopoverSource).not.toContain('position-anchor:')
    expect(appPopoverSource).not.toContain('.app-popover-panel.is-open')
    expect(appPopoverSource).toContain('overflow: visible;')
    expect(appPopoverSource).toContain('margin-block-start:')
    expect(appPopoverSource).toContain('margin-block-end:')
    expect(appPopoverSource).toContain('margin-inline-start:')
    expect(appPopoverSource).toContain('margin-inline-end:')
  })

  it('passes trigger button as implicit anchor source when opening programmatically via showPopover({ source })', async () => {
    const wrapper = mount(AppPopover, {
      props: {
        open: false,
      },
      slots: {
        default:
          '<template #default="{ commandProps }"><button class="invoker-btn" v-bind="commandProps">打开</button></template>',
        content: '<div>Content</div>',
      },
    })

    const panel = wrapper.find('.app-popover-panel')
    const triggerBtn = wrapper.find('.invoker-btn')
    const showPopoverSpy = vi.fn<(options?: { source?: HTMLElement }) => void>()
    Object.defineProperty(panel.element, 'showPopover', {
      configurable: true,
      value: showPopoverSpy,
    })

    await wrapper.setProps({ open: true } as Record<string, unknown>)
    await nextTick()

    expect(showPopoverSpy).toHaveBeenCalledExactlyOnceWith({ source: triggerBtn.element })
  })

  it('calls showPopover synchronously BEFORE emitting open so @open nextTick focus/scroll sees :popover-open', async () => {
    const events: string[] = []
    let nativeOpen = false
    let openDuringEmit = false
    let openDuringHandlerNextTick = false

    const wrapper = mount(AppPopover, {
      attachTo: document.body,
      props: {
        open: false,
        onOpen: () => {
          events.push('emit:open')
          openDuringEmit = panel.element.matches(':popover-open')
          void nextTick(() => {
            events.push('handler:nextTick')
            openDuringHandlerNextTick = panel.element.matches(':popover-open')
          })
        },
      },
      slots: {
        default: '<button class="test-btn">Trigger</button>',
        content: '<input class="jump-input" />',
      },
    })

    const panel = wrapper.find('.app-popover-panel')
    try {
      const origMatches = panel.element.matches.bind(panel.element)
      vi.spyOn(panel.element, 'matches').mockImplementation((selector: string) =>
        selector === ':popover-open' ? nativeOpen : origMatches(selector),
      )
      Object.defineProperty(panel.element, 'showPopover', {
        configurable: true,
        value: vi.fn<() => void>(() => {
          events.push('showPopover')
          nativeOpen = true
        }),
      })

      await wrapper.setProps({ open: true } as Record<string, unknown>)
      await nextTick()

      expect(openDuringEmit).toBe(true)
      expect(openDuringHandlerNextTick).toBe(true)
      expect(events).toEqual(['showPopover', 'emit:open', 'handler:nextTick'])
    } finally {
      wrapper.unmount()
    }
  })

  it('still invokes showPopover before emitting open when panel is not yet connected to document', async () => {
    const events: string[] = []
    const wrapper = mount(AppPopover, {
      props: {
        open: false,
        onOpen: () => {
          events.push('emit:open')
        },
      },
      slots: {
        default: '<button class="test-btn">Trigger</button>',
        content: '<div>Detached</div>',
      },
    })

    const panel = wrapper.find('.app-popover-panel')
    Object.defineProperty(panel.element, 'showPopover', {
      configurable: true,
      value: vi.fn<() => void>(() => {
        events.push('showPopover')
      }),
    })

    await wrapper.setProps({ open: true } as Record<string, unknown>)
    await nextTick()

    expect(events).toEqual(['showPopover', 'emit:open'])
  })

  it('closes synchronously via closeImmediately() before reactive watch flush and uses progressive @supports (overlay: auto)', async () => {
    const events: string[] = []
    let nativeOpen = false

    const wrapper = mount(AppPopover, {
      attachTo: document.body,
      props: {
        open: false,
        'onUpdate:open': (val: boolean) => {
          void wrapper.setProps({ open: val } as Record<string, unknown>)
        },
        onClose: () => {
          events.push('emit:close')
        },
      },
      slots: {
        default: '<button class="test-btn">Trigger</button>',
        content: '<div>Content</div>',
      },
    })

    const panel = wrapper.find('.app-popover-panel')
    try {
      const origMatches = panel.element.matches.bind(panel.element)
      vi.spyOn(panel.element, 'matches').mockImplementation((selector: string) =>
        selector === ':popover-open' ? nativeOpen : origMatches(selector),
      )
      Object.defineProperty(panel.element, 'showPopover', {
        configurable: true,
        value: vi.fn<() => void>(() => {
          events.push('showPopover')
          nativeOpen = true
        }),
      })
      Object.defineProperty(panel.element, 'hidePopover', {
        configurable: true,
        value: vi.fn<() => void>(() => {
          events.push('hidePopover')
          nativeOpen = false
        }),
      })

      await wrapper.setProps({ open: true } as Record<string, unknown>)
      await nextTick()
      expect(nativeOpen).toBe(true)

      const vm = wrapper.vm as unknown as { closeImmediately: () => void }
      vm.closeImmediately()

      // hidePopover 必须在同步调用栈立即退出 Top Layer，先于后续异步弹窗挂载
      expect(nativeOpen).toBe(false)
      expect(wrapper.emitted('update:open')).toContainEqual([false])

      await nextTick()
      await wrapper.setProps({ open: true } as Record<string, unknown>)
      await nextTick()
      expect(events).toEqual(['showPopover', 'hidePopover', 'emit:close', 'showPopover'])
      expect(appPopoverSource).toContain('@supports (overlay: auto)')
      expect(appPopoverSource).toContain('transition-behavior: allow-discrete;')
      expect(appPopoverSource).toContain('pointer-events: none;')
    } finally {
      wrapper.unmount()
    }
  })
})
