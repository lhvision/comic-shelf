import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import appTextClampSource from '@/components/AppTextClamp.vue?raw'
import AppTooltip from '@/components/AppTooltip.vue'
import appTooltipSource from '@/components/AppTooltip.vue?raw'
import AppPopover from '@/components/AppPopover.vue'
import AppDropdown from '@/components/AppDropdown.vue'
import SegmentedTabs from '@/components/SegmentedTabs.vue'
import type { DropdownOption } from '@/types'

const mainCssSource = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8')

describe('Modern Floating System', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('Tooltip & AppTooltip', () => {
    it('defaults to lazy: true (zero-DOM), wires aria-describedby onto the focusable trigger via scoped slot, and keeps mounted after first open for exit transitions', async () => {
      const wrapper = mount(AppTooltip, {
        props: {
          tip: '提示信息说明',
          side: 'top',
          align: 'center',
          delay: 50,
          hideDelay: 50,
        },
        slots: {
          default:
            '<template #default="{ triggerAttrs }"><button class="test-trigger" v-bind="triggerAttrs">悬停我</button></template>',
        },
      })

      const trigger = wrapper.find('.tooltip__trigger')
      const triggerBtn = wrapper.find('.test-trigger')
      expect(trigger.exists()).toBe(true)
      // 默认状态下 0 DOM 挂载，且非交互容器 .tooltip__trigger 绝不绑定 aria-describedby 或非法 interestfor
      expect(wrapper.find('.tooltip__tip').exists()).toBe(false)
      expect(trigger.attributes('aria-describedby')).toBeUndefined()
      expect(triggerBtn.attributes('aria-describedby')).toBeUndefined()
      expect(trigger.attributes('interestfor')).toBeUndefined()

      await wrapper.find('.tooltip-wrapper').trigger('mouseenter')
      vi.advanceTimersByTime(50)
      await nextTick()

      const tip = wrapper.find('.tooltip__tip')
      expect(tip.exists()).toBe(true)
      expect(tip.element.tagName).toBe('DIV')
      expect(tip.attributes('popover')).toBe('hint')
      expect(tip.attributes('role')).toBe('tooltip')
      expect(tip.text()).toBe('提示信息说明')

      expect(trigger.attributes('aria-describedby')).toBeUndefined()
      expect(triggerBtn.attributes('aria-describedby')).toBe(tip.attributes('id'))
      expect(tip.classes()).toContain('side-top')
      expect(tip.classes()).toContain('align-center')

      // 首次真正打开后关闭时保留 DOM，确保 Top Layer allow-discrete 退场补间完整播放
      await wrapper.find('.tooltip-wrapper').trigger('mouseleave')
      vi.advanceTimersByTime(50)
      await nextTick()
      expect(wrapper.find('.tooltip__tip').exists()).toBe(true)
      expect(wrapper.find('.tooltip__tip').classes()).not.toContain('is-visible')
    })

    it('supports toggletip mode with upfront aria-describedby/popovertarget on button and click activation after Escape', async () => {
      const wrapper = mount(AppTooltip, {
        props: {
          tip: '关于此选项的详细说明',
          side: 'top',
          toggletip: true,
        },
        slots: {
          default:
            '<template #default="{ triggerAttrs }"><button class="info-btn" v-bind="triggerAttrs">说明</button></template>',
        },
      })

      // 未交互前即已预挂载并把 aria-describedby / popovertarget / aria-expanded 绑定到聚焦按钮本身
      const tip = wrapper.find('.tooltip__tip')
      const btn = wrapper.find('.info-btn')
      expect(tip.exists()).toBe(true)
      const tipId = tip.attributes('id')
      expect(tipId).toBeTruthy()
      expect(wrapper.find('.tooltip__trigger').attributes('aria-describedby')).toBeUndefined()
      expect(btn.attributes('aria-describedby')).toBe(tipId)
      expect(btn.attributes('aria-controls')).toBe(tipId)
      expect(btn.attributes('aria-expanded')).toBe('false')
      expect(btn.attributes('popovertarget')).toBe(tipId)
      expect(btn.attributes('popovertargetaction')).toBe('show')

      // 点击触发立即打开
      await btn.trigger('click')
      await nextTick()
      expect(tip.classes()).toContain('is-visible')
      expect(btn.attributes('aria-expanded')).toBe('true')

      // Escape 收起后再次点击仍可重新打开
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await nextTick()
      expect(tip.classes()).not.toContain('is-visible')
      expect(btn.attributes('aria-expanded')).toBe('false')

      await btn.trigger('click')
      await nextTick()
      expect(tip.classes()).toContain('is-visible')
      expect(btn.attributes('aria-expanded')).toBe('true')

      wrapper.unmount()
    })

    it('ignores show() when disabled is true without scheduling timers or mounting tip', async () => {
      const wrapper = mount(AppTooltip, {
        props: {
          tip: '禁用态提示',
          disabled: true,
          delay: 50,
          lazy: true,
        },
        slots: {
          default:
            '<template #default="{ triggerAttrs }"><button class="disabled-trigger" v-bind="triggerAttrs">禁用</button></template>',
        },
      })

      expect(wrapper.find('.disabled-trigger').attributes('aria-describedby')).toBeUndefined()
      await wrapper.find('.tooltip-wrapper').trigger('mouseenter')
      vi.advanceTimersByTime(100)
      await nextTick()

      expect(wrapper.find('.tooltip__tip').exists()).toBe(false)
    })

    it('applies side and align classes for dynamic arrow targeting when lazy=false', () => {
      const wrapper = mount(AppTooltip, {
        props: {
          tip: '说明',
          side: 'top',
          align: 'end',
          lazy: false,
        },
        slots: {
          default: '<button>按钮</button>',
        },
      })

      const tip = wrapper.find('.tooltip__tip')
      expect(tip.classes()).toContain('side-top')
      expect(tip.classes()).toContain('align-end')
    })

    it('supports AppTooltip alias with rich content slot', () => {
      const wrapper = mount(AppTooltip, {
        props: {
          side: 'bottom',
          lazy: false,
        },
        slots: {
          default: '<span class="target">文本</span>',
          content: '<strong class="rich">富文本内容</strong>',
        },
      })

      const tip = wrapper.find('.tooltip__tip')
      expect(tip.find('.rich').exists()).toBe(true)
      expect(tip.text()).toContain('富文本内容')
    })

    it('keeps tooltip open when cursor moves onto the tip element (WCAG 1.4.13 hoverable)', async () => {
      const wrapper = mount(AppTooltip, {
        props: {
          tip: '说明文本',
          delay: 50,
          lazy: false,
        },
        slots: {
          default: '<button class="trigger">悬停</button>',
        },
      })

      const root = wrapper.find('.tooltip-wrapper')

      // 移入触发元素
      await root.trigger('mouseenter')
      vi.advanceTimersByTime(50)
      await nextTick()

      const tip = wrapper.find('.tooltip__tip')
      expect(tip.exists()).toBe(true)
      expect(tip.classes()).toContain('is-visible')

      // 移出触发元素（触发 150ms 缓冲计时）
      await root.trigger('mouseleave')

      // 50ms 内指针划入气泡本身（安全桥连通）
      vi.advanceTimersByTime(50)
      await tip.trigger('mouseenter')

      // 推进 200ms（已超过 150ms 缓冲延时）
      vi.advanceTimersByTime(200)
      await nextTick()
      // 气泡因处于悬停保护期而依然保持展开
      expect(tip.classes()).toContain('is-visible')

      // 最终光标移出气泡
      await tip.trigger('mouseleave')
      vi.advanceTimersByTime(150)
      await nextTick()
      expect(tip.classes()).not.toContain('is-visible')
    })

    it('delegates collision arrow/bridge flipping to pure CSS @container anchored(fallback: ...) without JS reflow', async () => {
      const wrapper = mount(AppTooltip, {
        props: {
          tip: '顶部提示',
          side: 'top',
          align: 'start',
          delay: 0,
          lazy: false,
        },
        slots: {
          default: '<button class="trigger">按钮</button>',
        },
      })

      const trigger = wrapper.find('.tooltip__trigger')
      const tip = wrapper.find('.tooltip__tip')
      const rectSpy = vi.spyOn(trigger.element, 'getBoundingClientRect')

      await wrapper.find('.tooltip-wrapper').trigger('mouseenter')
      vi.advanceTimersByTime(10)
      await nextTick()

      // 纯 CSS 锚点单源驱动：零 JS 几何测量，保留声明方位交由 @container anchored(fallback: ...) 翻转
      expect(rectSpy).not.toHaveBeenCalled()
      expect(tip.classes()).toContain('side-top')
      expect(tip.classes()).toContain('align-start')
      expect(tip.attributes('data-side')).toBe('top')
      expect(tip.attributes('data-align')).toBe('start')
      expect(tip.attributes('style')).toContain('--_tip-area: block-start span-inline-end')

      expect(appTooltipSource).not.toContain('updateActualSide')
      expect(appTooltipSource).not.toContain('.tooltip__tip.is-visible')
      expect(appTooltipSource).not.toContain(':is(.is-visible, :popover-open)')
      expect(appTooltipSource).not.toContain('@container anchored (')
      expect(appTooltipSource).not.toContain('or anchored(')
      expect(appTooltipSource).toContain(
        '@container anchored((fallback: flip-block) or (fallback: flip-block flip-inline))',
      )
      expect(appTooltipSource).toContain(
        '@container anchored((fallback: flip-inline) or (fallback: flip-block flip-inline))',
      )
      expect(appTooltipSource).toContain('@supports not (container-type: anchored)')
      expect(appTooltipSource).toContain('@supports (overlay: auto)')
      expect(appTooltipSource).toContain('transition-behavior: allow-discrete;')
      expect(appTooltipSource).toContain('pointer-events: none;')

      expect(mainCssSource).not.toContain('@container anchored (')
      expect(mainCssSource).not.toContain('or anchored(')
      expect(mainCssSource).toContain('@supports (container-type: anchored)')
      expect(mainCssSource).toContain('inset-block-start:')
      expect(mainCssSource).toContain('inset-inline-start:')
      expect(mainCssSource).toContain('border-block-start:')
      expect(mainCssSource).toContain('border-inline-start:')
      const clampBlock = appTextClampSource.match(/^\.app-text-clamp\s*\{[^}]+\}/m)?.[0] ?? ''
      expect(clampBlock).toMatch(/display:\s*-webkit-box\b/)
      expect(clampBlock).toMatch(/-webkit-box-orient:\s*vertical\b/)
      expect(clampBlock).toMatch(/-webkit-line-clamp:\s*var\(--_clamp-lines,\s*1\)/)
      expect(clampBlock).toMatch(/overflow:\s*hidden\b/)
      expect(clampBlock).not.toMatch(/overflow:\s*clip\b/)
      expect(mainCssSource).toContain('(fallback: flip-block)')
      expect(mainCssSource).toContain('(fallback: --popover-fit-comfort flip-block)')
      expect(mainCssSource).toContain('(fallback: --popover-fit-block flip-inline)')
    })

    it('dismisses on Escape (WCAG 1.4.13), syncs native toggle close, and guards rapid hide before nextTick', async () => {
      const wrapper = mount(AppTooltip, {
        props: {
          tip: '可按 Esc 关闭',
          delay: 0,
          hideDelay: 0,
          lazy: false,
        },
        slots: {
          default: '<button class="trigger">按钮</button>',
        },
      })

      const tip = wrapper.find('.tooltip__tip')
      const hidePopoverMock = vi.fn<() => void>()
      const showPopoverMock = vi.fn<() => void>()
      let popoverOpen = false
      Object.defineProperty(tip.element, 'showPopover', {
        configurable: true,
        value: () => {
          popoverOpen = true
          showPopoverMock()
        },
      })
      Object.defineProperty(tip.element, 'hidePopover', {
        configurable: true,
        value: () => {
          popoverOpen = false
          hidePopoverMock()
        },
      })
      const origMatches = tip.element.matches.bind(tip.element)
      vi.spyOn(tip.element, 'matches').mockImplementation((selector: string) =>
        selector === ':popover-open' ? popoverOpen : origMatches(selector),
      )

      await wrapper.find('.tooltip-wrapper').trigger('mouseenter')
      vi.advanceTimersByTime(0)
      await nextTick()
      expect(tip.classes()).toContain('is-visible')
      expect(showPopoverMock).toHaveBeenCalledTimes(1)

      // 模拟 Chrome/Android 148–150 / Samsung 31.0 等旧版 popover="hint" 部分实现或无原生 CloseWatcher 环境下按 Escape 关闭
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await nextTick()
      expect(tip.classes()).not.toContain('is-visible')
      expect(hidePopoverMock).toHaveBeenCalledTimes(1)

      // 再次打开后通过原生 toggle 事件同步关闭态
      await wrapper.find('.tooltip-wrapper').trigger('mouseenter')
      vi.advanceTimersByTime(0)
      await nextTick()
      expect(tip.classes()).toContain('is-visible')

      const closedToggle = new Event('toggle')
      Object.defineProperty(closedToggle, 'newState', { value: 'closed' })
      tip.element.dispatchEvent(closedToggle)
      await nextTick()
      expect(tip.classes()).not.toContain('is-visible')

      // lazy=true 模式下，在 nextTick 触发 showPopover 前即迅速关闭不得重新打开
      const lazyWrapper = mount(AppTooltip, {
        props: {
          tip: '快速关闭守卫',
          delay: 0,
          hideDelay: 0,
          lazy: true,
        },
        slots: {
          default: '<button>触发</button>',
        },
      })
      const lazyRoot = lazyWrapper.find('.tooltip-wrapper').element
      lazyRoot.dispatchEvent(new MouseEvent('mouseenter'))
      vi.advanceTimersByTime(0)
      lazyRoot.dispatchEvent(new MouseEvent('mouseleave'))
      vi.advanceTimersByTime(0)
      await nextTick()
      expect(lazyWrapper.find('.tooltip__tip').exists()).toBe(false)

      wrapper.unmount()
      lazyWrapper.unmount()
    })

    it('respects dynamic delay/hideDelay prop updates and cancels pending timers on unmount', async () => {
      const wrapper = mount(AppTooltip, {
        props: {
          tip: '动态延时提示',
          delay: 100,
          hideDelay: 100,
          lazy: false,
        },
        slots: {
          default: '<button class="trigger">按钮</button>',
        },
      })

      await wrapper.setProps({ delay: 300, hideDelay: 250 } as Record<string, unknown>)

      const root = wrapper.find('.tooltip-wrapper')
      const tip = wrapper.find('.tooltip__tip')

      await root.trigger('mouseenter')
      vi.advanceTimersByTime(150)
      await nextTick()
      expect(tip.classes()).not.toContain('is-visible')

      vi.advanceTimersByTime(150)
      await nextTick()
      expect(tip.classes()).toContain('is-visible')

      await root.trigger('mouseleave')
      vi.advanceTimersByTime(150)
      await nextTick()
      expect(tip.classes()).toContain('is-visible')

      vi.advanceTimersByTime(100)
      await nextTick()
      expect(tip.classes()).not.toContain('is-visible')

      // Schedule a pending show timer then unmount before it fires
      await root.trigger('mouseenter')
      const vm = wrapper.vm as unknown as { isVisible: boolean }
      wrapper.unmount()
      vi.advanceTimersByTime(500)
      await nextTick()
      expect(vm.isVisible).toBe(false)
    })
  })

  describe('AppPopover', () => {
    it('renders popover="auto" panel and handles toggle', async () => {
      const wrapper = mount(AppPopover, {
        props: {
          open: false,
          side: 'bottom',
          align: 'start',
        },
        slots: {
          default:
            '<template #default="{ toggle }"><button class="pop-btn" @click="toggle">展开</button></template>',
          content: '<div class="pop-content">浮层面板内容</div>',
        },
      })

      const popoverPanel = wrapper.find('.app-popover-panel')
      expect(popoverPanel.exists()).toBe(true)
      expect(popoverPanel.attributes('popover')).toBe('auto')
      expect(popoverPanel.classes()).not.toContain('is-open')

      await wrapper.find('.pop-btn').trigger('click')
      expect(wrapper.emitted('update:open')?.[0]).toEqual([true])
    })

    it('supports custom role prop on popover panel', () => {
      const wrapper = mount(AppPopover, {
        props: {
          role: 'dialog',
          ariaLabel: '测试对话框',
        },
      })
      const panel = wrapper.find('.app-popover-panel')
      expect(panel.attributes('role')).toBe('dialog')
      expect(panel.attributes('aria-label')).toBe('测试对话框')
    })
  })

  describe('AppDropdown', () => {
    const options: DropdownOption[] = [
      { key: 'opt1', label: '选项一', hint: '快捷键 1' },
      { key: 'opt2', label: '选项二', icon: 'check' },
      { key: 'sep', label: '', separator: true },
      { key: 'danger', label: '危险操作', danger: true },
    ]

    it('renders trigger text and options correctly', () => {
      const wrapper = mount(AppDropdown, {
        props: {
          options,
          modelValue: 'opt1',
        },
      })

      const triggerLabel = wrapper.find('.trigger-label')
      expect(triggerLabel.text()).toBe('选项一')

      const items = wrapper.findAll('.dropdown-item')
      expect(items.length).toBe(3) // 3 项 + 1 分割线
      expect(items[0]?.text()).toContain('选项一')
      expect(items[0]?.text()).toContain('快捷键 1')
      expect(items[2]?.classes()).toContain('is-danger')
    })

    it('selects option and emits update:modelValue and change', async () => {
      const wrapper = mount(AppDropdown, {
        props: {
          options,
          modelValue: 'opt1',
        },
      })

      const items = wrapper.findAll('.dropdown-item')
      await items[1]?.trigger('click')

      expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['opt2'])
      expect(wrapper.emitted('change')?.[0]).toEqual(['opt2'])
      expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({
        key: 'opt2',
        label: '选项二',
      })
    })

    it('navigates with keyboard ArrowDown / ArrowUp / Enter', async () => {
      const wrapper = mount(AppDropdown, {
        props: {
          options,
          modelValue: 'opt1',
        },
      })

      const trigger = wrapper.find('.dropdown-trigger')
      await trigger.trigger('click') // 打开下拉
      await trigger.trigger('keydown', { key: 'ArrowDown' })

      const activeItem = wrapper.find('.dropdown-item.is-active')
      expect(activeItem.text()).toContain('选项二')

      await trigger.trigger('keydown', { key: 'Enter' })
      expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['opt2'])
    })

    it('scrolls active item into view during continuous keyboard navigation', async () => {
      const scrollMock = vi.fn<() => void>()
      Element.prototype.scrollIntoView = scrollMock

      try {
        const wrapper = mount(AppDropdown, {
          props: {
            options,
            modelValue: 'opt1',
          },
        })

        const trigger = wrapper.find('.dropdown-trigger')
        await trigger.trigger('click')
        await trigger.trigger('keydown', { key: 'ArrowDown' })

        expect(scrollMock).toHaveBeenCalled()
      } finally {
        // @ts-expect-error cleanup polyfill
        delete Element.prototype.scrollIntoView
      }
    })

    it('does not render item-leading for action menu without icons', () => {
      const actionOptions: DropdownOption[] = [
        { key: 'remove', label: '移除本地缓存…', danger: true, hint: '不可撤销' },
      ]
      const wrapper = mount(AppDropdown, {
        props: {
          options: actionOptions,
        },
      })

      expect(wrapper.find('.item-leading').exists()).toBe(false)
      const label = wrapper.find('.item-label')
      expect(label.text()).toBe('移除本地缓存…')
    })

    it('keeps action menu stateless without checkmarks after clicking an option when v-model is omitted', async () => {
      const actionOptions: DropdownOption[] = [
        { key: 'share', label: '分享单本…' },
        { key: 'remove', label: '移除本地缓存…', danger: true },
      ]
      const wrapper = mount(AppDropdown, {
        props: {
          options: actionOptions,
        },
        slots: {
          trigger:
            '<template #trigger="{ triggerAttrs }"><button class="custom-trigger" v-bind="triggerAttrs">更多</button></template>',
        },
      })

      const trigger = wrapper.find('.custom-trigger')
      expect(trigger.attributes('aria-haspopup')).toBe('menu')

      const items = wrapper.findAll('.dropdown-item')
      await items[1]?.trigger('click')

      expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({ key: 'remove' })
      expect(wrapper.find('.item-leading').exists()).toBe(false)
      expect(items[1]?.classes()).not.toContain('is-selected')
    })

    it('lets Enter on a focused dropdown-item activate that item instead of stale activeIndex', async () => {
      const wrapper = mount(AppDropdown, {
        props: {
          options,
          modelValue: 'opt1',
        },
      })

      const trigger = wrapper.find('.dropdown-trigger')
      await trigger.trigger('click')

      const items = wrapper.findAll('.dropdown-item')
      await items[2]?.trigger('focus')
      await items[2]?.trigger('keydown', { key: 'Enter' })
      await items[2]?.trigger('click')

      expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['danger'])
      expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({ key: 'danger' })
    })

    it('binds triggerId to the default trigger button and forwards it via triggerAttrs', () => {
      const wrapper = mount(AppDropdown, {
        props: {
          options,
          modelValue: 'opt1',
          triggerId: 'select-chap',
        },
      })

      expect(wrapper.find('.dropdown-trigger').attributes('id')).toBe('select-chap')

      const withoutId = mount(AppDropdown, {
        props: {
          options,
          modelValue: 'opt1',
        },
      })

      expect(withoutId.find('.dropdown-trigger').attributes('id')).toBeUndefined()

      const customTrigger = mount(AppDropdown, {
        props: {
          options,
          modelValue: 'opt1',
          triggerId: 'custom-select-id',
        },
        slots: {
          trigger:
            '<template #trigger="{ triggerAttrs }"><button class="custom-trigger" v-bind="triggerAttrs">选择</button></template>',
        },
      })

      expect(customTrigger.find('.custom-trigger').attributes('id')).toBe('custom-select-id')
    })

    it('disables trigger interaction, blocks option selection, and closes when disabled flips true', async () => {
      const wrapper = mount(AppDropdown, {
        props: {
          options,
          modelValue: 'opt1',
          disabled: true,
        },
      })

      const trigger = wrapper.find('.dropdown-trigger')
      expect(wrapper.find('.app-dropdown-root').classes()).toContain('is-disabled')
      expect((trigger.element as HTMLButtonElement).disabled).toBe(true)

      await trigger.trigger('click')
      await trigger.trigger('keydown', { key: 'ArrowDown' })
      expect(trigger.attributes('aria-expanded')).toBe('false')

      await wrapper.findAll('.dropdown-item')[1]?.trigger('click')
      expect(wrapper.emitted('update:modelValue')).toBeUndefined()
      expect(wrapper.emitted('change')).toBeUndefined()
      expect(wrapper.emitted('select')).toBeUndefined()

      await wrapper.setProps({ disabled: false } as Record<string, unknown>)
      await trigger.trigger('click')
      expect(trigger.attributes('aria-expanded')).toBe('true')

      await wrapper.setProps({ disabled: true } as Record<string, unknown>)
      expect(trigger.attributes('aria-expanded')).toBe('false')
    })

    it('applies is-block and truncation classes with full title tooltips for long option labels', () => {
      const longLabel =
        '第 128 话：超长章节标题用于验证块级下拉触发器与菜单选项在弹窗内能够稳定省略截断而不撑破容器宽度'
      const longSub = '附加超长副标题说明用于验证副文案同样应用单行截断类名'
      const wrapper = mount(AppDropdown, {
        props: {
          options: [{ key: 'long', label: longLabel, sub: longSub, hint: '42 页' }],
          modelValue: 'long',
          block: true,
        },
      })

      expect(wrapper.find('.app-dropdown-root').classes()).toContain('is-block')

      const trigger = wrapper.find('.dropdown-trigger')
      expect(trigger.attributes('title')).toBe(longLabel)
      expect(wrapper.find('.trigger-label').classes()).toContain('truncate')
      expect(wrapper.find('.trigger-label').text()).toBe(longLabel)

      const item = wrapper.find('.dropdown-item')
      expect(item.attributes('title')).toBe(`${longLabel} (42 页)`)
      expect(wrapper.find('.item-label').classes()).toContain('truncate')
      expect(wrapper.find('.item-sub').classes()).toContain('truncate')
    })

    it('stops Escape propagation when open so parent modals stay open, but lets Escape bubble when closed', async () => {
      const parentEscSpy = vi.fn<() => void>()
      const host = document.createElement('div')
      host.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') parentEscSpy()
      })
      document.body.appendChild(host)

      const wrapper = mount(AppDropdown, {
        attachTo: host,
        props: {
          options,
          modelValue: 'opt1',
        },
      })

      try {
        const trigger = wrapper.find('.dropdown-trigger')

        // 闭合态按 Escape：放行冒泡（供父级 Modal 关闭弹窗）
        const closedEsc = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        })
        trigger.element.dispatchEvent(closedEsc)
        await nextTick()
        expect(closedEsc.defaultPrevented).toBe(false)
        expect(parentEscSpy).toHaveBeenCalledTimes(1)

        // 展开态按 Escape：拦截冒泡并仅关闭下拉面板
        await trigger.trigger('click')
        expect(trigger.attributes('aria-expanded')).toBe('true')

        const openEsc = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        })
        trigger.element.dispatchEvent(openEsc)
        await nextTick()
        expect(openEsc.defaultPrevented).toBe(true)
        expect(trigger.attributes('aria-expanded')).toBe('false')
        expect(parentEscSpy).toHaveBeenCalledTimes(1)

        // 展开态在菜单项内按 Escape：同样拦截冒泡并仅关闭下拉面板
        await trigger.trigger('click')
        expect(trigger.attributes('aria-expanded')).toBe('true')

        const itemEsc = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        })
        const firstItem = wrapper.find<HTMLButtonElement>('.dropdown-item')
        firstItem.element.focus()
        expect(document.activeElement).toBe(firstItem.element)
        firstItem.element.dispatchEvent(itemEsc)
        await nextTick()
        expect(itemEsc.defaultPrevented).toBe(true)
        expect(trigger.attributes('aria-expanded')).toBe('false')
        expect(document.activeElement).toBe(trigger.element)
        expect(parentEscSpy).toHaveBeenCalledTimes(1)

        // 展开态焦点位于面板外部（模拟 Safari 非聚焦点击或点击滚动条/外边距）按 Escape：同样关闭并归还焦点至触发器
        await trigger.trigger('click')
        expect(trigger.attributes('aria-expanded')).toBe('true')
        const outsideBtn = document.createElement('button')
        host.appendChild(outsideBtn)
        outsideBtn.focus()
        expect(document.activeElement).toBe(outsideBtn)

        const outsideEsc = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        })
        outsideBtn.dispatchEvent(outsideEsc)
        await nextTick()
        expect(outsideEsc.defaultPrevented).toBe(true)
        expect(trigger.attributes('aria-expanded')).toBe('false')
        expect(document.activeElement).toBe(trigger.element)
        expect(parentEscSpy).toHaveBeenCalledTimes(1)

        // 焦点位于 .dropdown-item 内点击选定并关闭后：同样归还焦点至触发器
        await trigger.trigger('click')
        const secondItem = wrapper.findAll<HTMLButtonElement>('.dropdown-item')[1]!
        secondItem.element.focus()
        expect(document.activeElement).toBe(secondItem.element)
        await secondItem.trigger('click')
        await nextTick()
        expect(trigger.attributes('aria-expanded')).toBe('false')
        expect(document.activeElement).toBe(trigger.element)
      } finally {
        wrapper.unmount()
        host.remove()
      }
    })

    it('binds commandfor/command="toggle-popover" on triggers to prevent Light Dismiss double-toggle race and toggles cleanly in jsdom', async () => {
      const wrapper = mount(AppDropdown, {
        props: {
          options,
          modelValue: 'opt1',
        },
      })

      const trigger = wrapper.find('.dropdown-trigger')
      const popoverPanel = wrapper.find('.app-popover-panel')
      const popoverId = popoverPanel.attributes('id')

      expect(popoverId).toBeTruthy()
      expect(trigger.attributes('commandfor')).toBe(popoverId)
      expect(trigger.attributes('command')).toBe('toggle-popover')

      // jsdom（无原生 commandForElement）下点击开合稳定
      await trigger.trigger('click')
      expect(trigger.attributes('aria-expanded')).toBe('true')
      await trigger.trigger('click')
      expect(trigger.attributes('aria-expanded')).toBe('false')

      // 模拟原生支持 Invoker Commands 的浏览器：由原生 commandfor 接管，AppPopover 不再二次 toggle
      Object.defineProperty(HTMLButtonElement.prototype, 'commandForElement', {
        configurable: true,
        value: null,
      })
      try {
        await trigger.trigger('click')
        expect(trigger.attributes('aria-expanded')).toBe('false')
      } finally {
        delete (HTMLButtonElement.prototype as unknown as Record<string, unknown>).commandForElement
      }

      // 禁用态剥离 commandfor/command，防止误触发
      await wrapper.setProps({ disabled: true } as Record<string, unknown>)
      expect(trigger.attributes('commandfor')).toBeUndefined()
      expect(trigger.attributes('command')).toBeUndefined()

      // 自定义 trigger 插槽通过 triggerAttrs 同步继承 commandfor/command
      const customWrapper = mount(AppDropdown, {
        props: {
          options,
          modelValue: 'opt1',
        },
        slots: {
          trigger:
            '<template #trigger="{ triggerAttrs }"><button class="custom-invoker" v-bind="triggerAttrs">菜单</button></template>',
        },
      })
      const customPanelId = customWrapper.find('.app-popover-panel').attributes('id')
      const customInvoker = customWrapper.find('.custom-invoker')
      expect(customInvoker.attributes('commandfor')).toBe(customPanelId)
      expect(customInvoker.attributes('command')).toBe('toggle-popover')
      expect(customInvoker.attributes('aria-haspopup')).toBe('listbox')
      expect(customInvoker.attributes('aria-expanded')).toBe('false')
    })

    it('displays selected option label when both label prop and v-model are provided', async () => {
      const sortOptions: DropdownOption[] = [
        { key: 'recent', label: '最近收录' },
        { key: 'title', label: '标题' },
      ]

      const wrapper = mount(AppDropdown, {
        props: {
          label: '排序',
          modelValue: 'recent',
          options: sortOptions,
        },
      })

      const triggerLabel = wrapper.find('.trigger-label')
      expect(triggerLabel.text()).toBe('最近收录') // 不应显示静态的“排序”，应展示选中的“最近收录”

      const items = wrapper.findAll('.dropdown-item')
      await items[1]?.trigger('click')

      expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['title'])
      expect(wrapper.emitted('change')?.[0]).toEqual(['title'])
    })

    it('combines external ariaLabelledby with internal trigger value id so screen readers announce both label and selected value', () => {
      const wrapper = mount(AppDropdown, {
        props: {
          options,
          modelValue: 'opt1',
          triggerId: 'select-chap',
          ariaLabelledby: 'select-chap-label',
        },
      })

      const trigger = wrapper.find('.dropdown-trigger')
      const valueSpan = wrapper.find('.trigger-label')
      const panel = wrapper.find('.dropdown-menu-panel')
      const listbox = wrapper.find('.dropdown-options-list')

      expect(trigger.attributes('id')).toBe('select-chap')
      expect(valueSpan.attributes('id')).toBeTruthy()
      expect(trigger.attributes('aria-labelledby')).toBe(
        `select-chap-label ${valueSpan.attributes('id')}`,
      )
      expect(listbox.attributes('aria-labelledby')).toBe('select-chap-label')
      expect(panel.attributes('aria-label')).toBeUndefined()
    })

    it('dismisses popover synchronously BEFORE emitting select and skips trigger focus when overlay transition is unsupported (iOS Safari fallback)', async () => {
      const events: string[] = []
      let nativeOpen = false

      vi.stubGlobal('CSS', {
        supports: vi.fn<(prop: string, val?: string) => boolean>(
          (prop, val) => !(prop === 'overlay' && val === 'auto'),
        ),
      })

      const wrapper = mount(AppDropdown, {
        attachTo: document.body,
        props: {
          options,
        },
        slots: {
          trigger:
            '<template #trigger="{ triggerAttrs }"><button class="more-trigger" v-bind="triggerAttrs">更多</button></template>',
        },
        attrs: {
          onSelect: () => {
            events.push(`emit:select:popoverOpen=${nativeOpen}`)
          },
        },
      })

      const panelEl = wrapper.find('.app-popover-panel').element
      try {
        const origMatches = panelEl.matches.bind(panelEl)
        vi.spyOn(panelEl, 'matches').mockImplementation((selector: string) =>
          selector === ':popover-open' ? nativeOpen : origMatches(selector),
        )
        Object.defineProperty(panelEl, 'showPopover', {
          configurable: true,
          value: vi.fn<() => void>(() => {
            nativeOpen = true
            events.push('showPopover')
          }),
        })
        Object.defineProperty(panelEl, 'hidePopover', {
          configurable: true,
          value: vi.fn<() => void>(() => {
            nativeOpen = false
            events.push('hidePopover')
          }),
        })

        const trigger = wrapper.find('.more-trigger')
        await trigger.trigger('click')
        expect(nativeOpen).toBe(true)

        // 模拟 iOS 触屏点击菜单项：document.activeElement 停留在 body（非下拉内部）
        ;(document.activeElement as HTMLElement | null)?.blur?.()
        expect(document.activeElement).toBe(document.body)

        const firstItem = wrapper.find('.dropdown-item')
        await firstItem.trigger('click')
        await nextTick()

        expect(nativeOpen).toBe(false)
        expect(events).toEqual(['showPopover', 'hidePopover', 'emit:select:popoverOpen=false'])
        expect(document.activeElement).toBe(document.body)
      } finally {
        wrapper.unmount()
        vi.unstubAllGlobals()
      }
    })

    it('preserves smooth discrete exit animation and trigger focus restoration when CSS overlay transition is supported', async () => {
      const events: string[] = []
      let nativeOpen = false

      vi.stubGlobal('CSS', {
        supports: vi.fn<(prop: string, val?: string) => boolean>(
          (prop, val) => prop === 'overlay' && val === 'auto',
        ),
      })

      const wrapper = mount(AppDropdown, {
        attachTo: document.body,
        props: {
          options,
        },
        slots: {
          trigger:
            '<template #trigger="{ triggerAttrs }"><button class="more-trigger" v-bind="triggerAttrs">更多</button></template>',
        },
        attrs: {
          onSelect: () => {
            events.push(`emit:select:popoverOpen=${nativeOpen}`)
          },
        },
      })

      const panelEl = wrapper.find('.app-popover-panel').element as HTMLElement
      try {
        const origMatches = panelEl.matches.bind(panelEl)
        vi.spyOn(panelEl, 'matches').mockImplementation((selector: string) =>
          selector === ':popover-open' ? nativeOpen : origMatches(selector),
        )
        Object.defineProperty(panelEl, 'showPopover', {
          configurable: true,
          value: vi.fn<() => void>(() => {
            nativeOpen = true
            events.push('showPopover')
          }),
        })
        Object.defineProperty(panelEl, 'hidePopover', {
          configurable: true,
          value: vi.fn<() => void>(() => {
            nativeOpen = false
            events.push('hidePopover')
          }),
        })

        const trigger = wrapper.find('.more-trigger')
        await trigger.trigger('click')
        expect(nativeOpen).toBe(true)

        const firstItem = wrapper.find('.dropdown-item')
        ;(firstItem.element as HTMLElement).focus()
        await firstItem.trigger('click')
        await nextTick()

        expect(nativeOpen).toBe(false)
        // 支持 overlay 过渡的内核：保留原有先派发再平滑收起的顺序
        expect(events).toEqual(['showPopover', 'emit:select:popoverOpen=true', 'hidePopover'])
        expect(document.activeElement).toBe(trigger.element)
      } finally {
        wrapper.unmount()
        vi.unstubAllGlobals()
      }
    })
  })

  describe('SegmentedTabs with Anchor Indicator', () => {
    it('sets dynamic anchorName on active tab button', () => {
      const wrapper = mount(SegmentedTabs, {
        props: {
          modelValue: 'tab1',
          items: [
            { key: 'tab1', label: '标签一' },
            { key: 'tab2', label: '标签二' },
          ],
        },
      })

      const tabs = wrapper.findAll('.segmented-tab')
      const activeTab = tabs[0]!
      const inactiveTab = tabs[1]!

      expect(activeTab.classes()).toContain('is-active')
      expect(activeTab.attributes('style')).toContain('anchor-name:')
      expect(inactiveTab.attributes('style')).toBeUndefined()
    })
  })
})
