import { describe, expect, it, vi } from 'vite-plus/test'
import {
  floatingAlignmentStyle,
  floatingArea,
  hideNativePopover,
  isNativePopoverOpen,
  showNativePopover,
  type NativePopoverElement,
} from '@/utils/floating'

describe('floating utilities', () => {
  it('maps side and align combinations to CSS position-area and alignment properties', () => {
    expect(floatingArea('top', 'center', 'block-end')).toBe('block-start')
    expect(floatingArea('bottom', 'start', 'block-start')).toBe('block-end span-inline-end')
    expect(floatingArea('left', 'end', 'block-start')).toBe('inline-start span-block-start')
    expect(floatingArea('right', 'center', 'block-start')).toBe('inline-end')

    expect(floatingAlignmentStyle('bottom', 'center')).toEqual({
      justifySelf: 'anchor-center',
      alignSelf: 'auto',
    })
    expect(floatingAlignmentStyle('left', 'end')).toEqual({
      justifySelf: 'auto',
      alignSelf: 'end',
    })
  })

  it('safely detects, shows, and hides native popovers with graceful error fallback', () => {
    expect(isNativePopoverOpen(null)).toBe(false)
    expect(
      isNativePopoverOpen({
        matches: () => {
          throw new Error('unsupported selector')
        },
      } as unknown as Pick<Element, 'matches'>),
    ).toBe(false)

    let open = false
    const showPopover = vi.fn<(options?: { source?: HTMLElement }) => void>(() => {
      open = true
    })
    const hidePopover = vi.fn<() => void>(() => {
      open = false
    })
    const el = {
      matches: (selector: string) => selector === ':popover-open' && open,
      showPopover,
      hidePopover,
    } as unknown as NativePopoverElement

    const anchor = document.createElement('button')
    showNativePopover(el, { source: anchor })
    expect(showPopover).toHaveBeenCalledWith({ source: anchor })
    expect(isNativePopoverOpen(el)).toBe(true)

    // 已展开时再次 showNativePopover 为幂等无操作
    showNativePopover(el)
    expect(showPopover).toHaveBeenCalledTimes(1)

    hideNativePopover(el)
    expect(hidePopover).toHaveBeenCalledTimes(1)
    expect(isNativePopoverOpen(el)).toBe(false)

    // 已收起时再次 hideNativePopover 为幂等无操作
    hideNativePopover(el)
    expect(hidePopover).toHaveBeenCalledTimes(1)
  })
})
