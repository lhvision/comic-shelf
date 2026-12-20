import { describe, it, expect, vi } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { h, nextTick } from 'vue'
import Modal from '@/components/Modal.vue'
import AppDropdown from '@/components/AppDropdown.vue'

describe('Modal Component', () => {
  it('renders default paper theme and size-md correctly', () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '测试纸间弹窗',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
    })

    const panel = wrapper.find('.modal-panel')
    expect(panel.exists()).toBe(true)
    expect(panel.classes()).toContain('is-paper')
    expect(panel.classes()).toContain('size-md')
    expect(wrapper.find('.ambient-watermark').exists()).toBe(true)
    expect(wrapper.find('.modal-head h2').text()).toBe('测试纸间弹窗')
  })

  it('renders reader dark room variant and custom size correctly', () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '阅读设置',
        variant: 'reader',
        size: 'lg',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
    })

    const panel = wrapper.find('.modal-panel')
    expect(panel.exists()).toBe(true)
    expect(panel.classes()).toContain('is-reader')
    expect(panel.classes()).toContain('size-lg')
    // By default, watermark is disabled in reader dark room
    expect(wrapper.find('.ambient-watermark').exists()).toBe(false)
  })

  it('emits cancel on close button click and scrim click', async () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '测试弹窗',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
    })

    await wrapper.find('.modal-close').trigger('click')
    expect(wrapper.emitted('cancel')).toBeTruthy()

    const scrimWrapper = mount(Modal, {
      props: {
        open: true,
        title: '测试遮罩弹窗',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
    })
    await scrimWrapper.find('.modal-scrim').trigger('click')
    expect(scrimWrapper.emitted('cancel')).toBeTruthy()
  })

  it('emits cancel on Escape keydown', async () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '测试键盘弹窗',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
      attachTo: document.body,
    })

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('cancel')).toBeTruthy()
    wrapper.unmount()
  })

  it('traps focus on Tab and Shift+Tab keydown', async () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '焦点测试',
      },
      slots: {
        default: '<button class="inner-btn">内部按钮</button>',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
      attachTo: document.body,
    })

    const closeBtn = wrapper.find<HTMLButtonElement>('.modal-close').element
    const innerBtn = wrapper.find<HTMLButtonElement>('.inner-btn').element

    // When focus is at last element (innerBtn), pressing Tab should cycle to first (closeBtn)
    innerBtn.focus()
    expect(document.activeElement).toBe(innerBtn)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    expect(document.activeElement).toBe(closeBtn)

    // When focus is at first element (closeBtn), Shift+Tab should cycle to last (innerBtn)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true }))
    expect(document.activeElement).toBe(innerBtn)

    wrapper.unmount()
  })

  it('focuses [autofocus] control first in fallback mode and skips disabled controls', async () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '首焦测试',
      },
      slots: {
        default: '<input id="primary-input" autofocus /><button id="other-btn">其他</button>',
        footer: '<button id="disabled-safe" disabled autofocus>禁用</button>',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
      attachTo: document.body,
    })

    try {
      await nextTick()
      await nextTick()
      expect(document.activeElement).toBe(wrapper.find('#primary-input').element)
    } finally {
      wrapper.unmount()
    }
  })

  it('skips manual Tab focus trap when native dialog showModal is available', async () => {
    const showModalSpy = vi.fn<HTMLDialogElement['showModal']>(function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    })
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: showModalSpy,
    })
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '原生焦点测试',
      },
      slots: {
        default: '<button class="inner-btn">内部按钮</button>',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
      attachTo: document.body,
    })

    try {
      await nextTick()
      expect(showModalSpy).toHaveBeenCalled()

      const closeBtn = wrapper.find<HTMLButtonElement>('.modal-close').element
      const innerBtn = wrapper.find<HTMLButtonElement>('.inner-btn').element
      innerBtn.focus()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
      expect(document.activeElement).toBe(innerBtn)
      expect(document.activeElement).not.toBe(closeBtn)
    } finally {
      wrapper.unmount()
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    }
  })

  it('triggers attention on Escape in native mode when closing is prevented', async () => {
    const showModalSpy = vi.fn<HTMLDialogElement['showModal']>(function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    })
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: showModalSpy,
    })
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '原生防关闭测试',
        preventClose: true,
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
      attachTo: document.body,
    })

    try {
      await nextTick()
      expect(showModalSpy).toHaveBeenCalled()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      await nextTick()
      expect(wrapper.emitted('cancel')).toBeFalsy()
      expect(wrapper.find('.modal-panel').classes()).toContain('is-shaking')
    } finally {
      wrapper.unmount()
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    }
  })

  it('preserves native dialog mode when reopened while dialog.open is still true', async () => {
    const showModalSpy = vi.fn<HTMLDialogElement['showModal']>(function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    })
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: showModalSpy,
    })
    const origMatches = Element.prototype.matches.bind(document.documentElement)
    const matchesSpy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      if (selector === ':modal') return this.hasAttribute('open')
      return Reflect.apply(origMatches, this, [selector]) as boolean
    })
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '重开模态测试',
      },
      slots: {
        default: '<button class="inner-btn">内部按钮</button>',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
      attachTo: document.body,
    })

    try {
      await nextTick()
      expect(showModalSpy).toHaveBeenCalledTimes(1)
      // 模拟离场过渡尚未销毁节点时快速重开（open false -> true）
      await wrapper.setProps({ open: false } as Record<string, unknown>)
      await wrapper.setProps({ open: true } as Record<string, unknown>)
      await nextTick()

      const closeBtn = wrapper.find<HTMLButtonElement>('.modal-close').element
      const innerBtn = wrapper.find<HTMLButtonElement>('.inner-btn').element
      innerBtn.focus()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
      expect(document.activeElement).toBe(innerBtn)
      expect(document.activeElement).not.toBe(closeBtn)
    } finally {
      matchesSpy.mockRestore()
      wrapper.unmount()
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    }
  })

  it('renders native <dialog> with closedby="any" and syncs toggle events', async () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '原生对话框测试',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
    })

    const dialog = wrapper.find('dialog.modal-dialog')
    expect(dialog.exists()).toBe(true)
    expect(dialog.attributes('closedby')).toBe('any')
    expect(dialog.attributes('id')).toBeTruthy()

    const closeBtn = wrapper.find('button.modal-close')
    expect(closeBtn.attributes('command')).toBe('close')
    expect(closeBtn.attributes('commandfor')).toBe(dialog.attributes('id'))

    // Simulate native toggle event closing dialog
    const toggleEvent = new Event('toggle') as Event & { newState?: 'open' | 'closed' }
    toggleEvent.newState = 'closed'
    dialog.element.dispatchEvent(toggleEvent)

    expect(wrapper.emitted('cancel')).toBeTruthy()
    expect(wrapper.emitted('update:open')?.[0]).toEqual([false])
  })

  it('respects closeOnBackdrop=false and triggers attention instead of cancel', async () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '不可点击遮罩关闭',
        closeOnBackdrop: false,
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
    })

    const scrim = wrapper.find('.modal-scrim')
    expect(scrim.exists()).toBe(true)
    await scrim.trigger('click')

    // Cancel should NOT have been emitted
    expect(wrapper.emitted('cancel')).toBeFalsy()

    // Panel should have received is-shaking class
    expect(wrapper.find('.modal-panel').classes()).toContain('is-shaking')
  })

  it('respects closeOnEsc=false and preventClose=true', async () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '完全强制进行中',
        preventClose: true,
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
      attachTo: document.body,
    })

    // Close button should not be rendered
    expect(wrapper.find('.modal-close').exists()).toBe(false)

    // Esc should not close
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('cancel')).toBeFalsy()

    // Scrim click should not close
    await wrapper.find('.modal-scrim').trigger('click')
    expect(wrapper.emitted('cancel')).toBeFalsy()

    expect(wrapper.find('.modal-panel').classes()).toContain('is-shaking')
    wrapper.unmount()
  })

  it('prevents default on beforeunload when open=true and preventClose=true', () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '防误触关闭测试',
        preventClose: true,
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
      attachTo: document.body,
    })

    const beforeUnloadEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(beforeUnloadEvent)
    expect(beforeUnloadEvent.defaultPrevented).toBe(true)
    expect(beforeUnloadEvent.returnValue).toBeFalsy()

    wrapper.unmount()
  })

  it('registers no window beforeunload or keydown listeners while closed and toggles them reactively', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const countEvent = (spy: typeof addSpy, type: string) =>
      spy.mock.calls.filter(([eventType]) => eventType === type).length

    try {
      const wrapper = mount(Modal, {
        props: {
          open: false,
          title: '休眠态监听器测试',
          preventClose: true,
        },
        global: {
          stubs: {
            Teleport: true,
          },
        },
        attachTo: document.body,
      })

      expect(countEvent(addSpy, 'beforeunload')).toBe(0)
      expect(countEvent(addSpy, 'keydown')).toBe(0)

      const idleUnload = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(idleUnload)
      expect(idleUnload.defaultPrevented).toBe(false)

      // Opening without preventClose attaches only keydown (keeps bfcache clean)
      await wrapper.setProps({ open: true, preventClose: false } as Record<string, unknown>)
      expect(countEvent(addSpy, 'keydown')).toBe(1)
      expect(countEvent(addSpy, 'beforeunload')).toBe(0)

      // Enabling preventClose while open attaches beforeunload
      await wrapper.setProps({ preventClose: true } as Record<string, unknown>)
      expect(countEvent(addSpy, 'beforeunload')).toBe(1)

      const activeUnload = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(activeUnload)
      expect(activeUnload.defaultPrevented).toBe(true)

      // Closing tears down both global listeners
      await wrapper.setProps({ open: false } as Record<string, unknown>)
      expect(countEvent(removeSpy, 'beforeunload')).toBe(1)
      expect(countEvent(removeSpy, 'keydown')).toBe(1)

      const closedUnload = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(closedUnload)
      expect(closedUnload.defaultPrevented).toBe(false)

      wrapper.unmount()
    } finally {
      addSpy.mockRestore()
      removeSpy.mockRestore()
    }
  })

  it('hides close button when showCloseButton=false', () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '无关闭按钮',
        showCloseButton: false,
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
    })

    expect(wrapper.find('.modal-close').exists()).toBe(false)
  })

  it('restores previous active element focus on close and unmount', async () => {
    const triggerBtn = document.createElement('button')
    triggerBtn.id = 'trigger-btn'
    document.body.appendChild(triggerBtn)
    triggerBtn.focus()
    expect(document.activeElement).toBe(triggerBtn)

    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '焦点记忆归还测试',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
      attachTo: document.body,
    })

    // Close modal
    await wrapper.find('.modal-close').trigger('click')
    wrapper.unmount()

    expect(document.activeElement).toBe(triggerBtn)
    document.body.removeChild(triggerBtn)
  })

  it('uses aria-label fallback when no title is provided', () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        ariaLabel: '无障碍浮层描述',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
    })

    const dialog = wrapper.find('dialog.modal-dialog')
    expect(dialog.attributes('aria-label')).toBe('无障碍浮层描述')
    expect(dialog.attributes('aria-labelledby')).toBeUndefined()
  })

  it('handles command="close" with preventDefault and respects preventClose', async () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '指令测试',
        preventClose: true,
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
    })

    const dialog = wrapper.find('dialog.modal-dialog')
    const cmdEvent = new Event('command', { cancelable: true }) as Event & { command?: string }
    cmdEvent.command = 'close'
    dialog.element.dispatchEvent(cmdEvent)
    await nextTick()

    expect(cmdEvent.defaultPrevented).toBe(true)
    expect(wrapper.emitted('cancel')).toBeFalsy()
    expect(wrapper.find('.modal-panel').classes()).toContain('is-shaking')
  })

  it('defers Escape to an open popover inside dialog or an already defaultPrevented event', async () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '嵌套浮层弹窗',
      },
      slots: {
        default: '<div popover="auto" class="inner-popover is-open">展开中浮层</div>',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
      attachTo: document.body,
    })

    try {
      // 存在展开态 popover 时，按 Escape 放行给顶层 popover，不关闭整个 Modal
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      expect(wrapper.emitted('cancel')).toBeFalsy()

      // 模拟原生 :popover-open 命中同样放行
      const dialog = wrapper.find('dialog.modal-dialog').element
      const popoverEl = wrapper.find('.inner-popover').element
      popoverEl.classList.remove('is-open')
      const origQuerySelector = dialog.querySelector.bind(dialog)
      const querySpy = vi.spyOn(dialog, 'querySelector').mockImplementation((selector: string) => {
        if (selector === '[popover]:popover-open') {
          return popoverEl
        }
        return origQuerySelector(selector)
      })
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      expect(wrapper.emitted('cancel')).toBeFalsy()
      querySpy.mockRestore()

      // 事件已被内层消费（defaultPrevented=true）时同样不关闭 Modal
      const preventedEsc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
      preventedEsc.preventDefault()
      window.dispatchEvent(preventedEsc)
      expect(wrapper.emitted('cancel')).toBeFalsy()

      // 无展开 popover 且未阻止默认行为时，常规按 Escape 正常关闭弹窗
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      expect(wrapper.emitted('cancel')).toHaveLength(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps Modal open when Escape closes an inner AppDropdown even while focus is on modal-close (Safari baseline)', async () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '含下拉弹窗',
      },
      slots: {
        default: () =>
          h(AppDropdown, {
            options: [
              { key: 'a', label: '第一话' },
              { key: 'b', label: '第二话' },
            ],
            modelValue: 'a',
          }),
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
      attachTo: document.body,
    })

    try {
      const closeBtn = wrapper.find<HTMLButtonElement>('.modal-close')
      const trigger = wrapper.find<HTMLButtonElement>('.dropdown-trigger')

      // 打开下拉后模拟 Safari 点击按钮不聚焦、焦点仍停留在 .modal-close
      await trigger.trigger('click')
      expect(trigger.attributes('aria-expanded')).toBe('true')
      closeBtn.element.focus()
      expect(document.activeElement).toBe(closeBtn.element)

      // 第一次 Escape：只关闭下拉并归还焦点至触发器，Modal 保持打开
      const firstEsc = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      })
      closeBtn.element.dispatchEvent(firstEsc)
      await nextTick()

      expect(trigger.attributes('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(trigger.element)
      expect(wrapper.emitted('cancel')).toBeFalsy()

      // 第二次 Escape：下拉已关闭，现在关闭整个 Modal
      const secondEsc = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      })
      trigger.element.dispatchEvent(secondEsc)
      await nextTick()

      expect(wrapper.emitted('cancel')).toHaveLength(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('defers Escape while any nested popover (including hint) is open, then closes Modal once they are dismissed', () => {
    const wrapper = mount(Modal, {
      props: {
        open: true,
        title: '含提示气泡与下拉的弹窗',
      },
      slots: {
        default:
          '<span popover="hint" class="inner-hint is-open">提示信息</span><div popover="auto" class="inner-auto is-open">展开中浮层</div>',
      },
      global: {
        stubs: {
          Teleport: true,
        },
      },
      attachTo: document.body,
    })

    try {
      const dialog = wrapper.find('dialog.modal-dialog').element
      const autoPopover = wrapper.find('.inner-auto').element

      // 1) jsdom 回退路径：popover="auto" 处于打开态时正常拦截 Escape，不关闭 Modal
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      expect(wrapper.emitted('cancel')).toBeFalsy()

      // 2) 模拟原生 :popover-open 匹配：仅当选择器匹配 auto/"" 且对应节点处于 .is-open 时才返回命中
      const origQuerySelector = dialog.querySelector.bind(dialog)
      const querySpy = vi.spyOn(dialog, 'querySelector').mockImplementation((selector: string) => {
        if (selector.includes(':popover-open')) {
          return origQuerySelector(selector.replaceAll(':popover-open', '.is-open'))
        }
        return origQuerySelector(selector)
      })

      // auto 浮层仍处于打开态时，原生路径同样拦截 Escape
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      expect(wrapper.emitted('cancel')).toBeFalsy()

      // 3) 关闭 auto 浮层后仅剩 popover="hint" 处于打开态：提示气泡也属于内层浮层，Escape 不得关闭 Modal
      autoPopover.classList.remove('is-open')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      expect(wrapper.emitted('cancel')).toBeFalsy()

      // 4) hint 气泡也已关闭后，Escape 正常关闭 Modal
      const hintPopover = wrapper.find('.inner-hint').element
      hintPopover.classList.remove('is-open')
      querySpy.mockRestore()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      expect(wrapper.emitted('cancel')).toHaveLength(1)
    } finally {
      wrapper.unmount()
    }
  })
})
