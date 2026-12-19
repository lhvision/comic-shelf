import {
  computed,
  nextTick,
  readonly,
  ref,
  toValue,
  watch,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'
import { useEventListener } from '@vueuse/core'
import type { DropdownOption } from '@/types'

/**
 * 下拉面板键盘导航与焦点管理配置。
 */
export interface UseDropdownNavigationOptions<T extends string | number> {
  /** 当前可见的下拉选项列表 */
  visibleOptions: MaybeRefOrGetter<DropdownOption<T>[]>
  /** 当前选中值 */
  selectedKey: MaybeRefOrGetter<T | null | undefined>
  /** 下拉面板是否展开 */
  isOpen: Ref<boolean>
  /** 是否禁用 */
  disabled: MaybeRefOrGetter<boolean>
  /** 是否展示搜索框 */
  showSearchInput: MaybeRefOrGetter<boolean>
  /** 当前是否处于截断态（存在「展开全部」按钮） */
  isTruncated: MaybeRefOrGetter<boolean>
  /** 面板容器元素引用 */
  panelRef: Ref<HTMLElement | null>
  /** 搜索输入框引用 */
  searchInputEl: Ref<HTMLInputElement | null>
  /** 获取 popover 根节点元素（用于判断是否仍在文档树中） */
  getRootElement: () => HTMLElement | undefined
  /** 选项 DOM id 前缀（用于 aria-activedescendant） */
  optionIdPrefix: string
  /** 关闭面板并归还焦点至触发器 */
  onCloseAndRestoreFocus: (event?: KeyboardEvent) => void
  /** 选中某一项时的回调 */
  onSelectOption: (option: DropdownOption<T>) => void
}

/**
 * 封装 `AppDropdown` 的活动项高亮、键盘导航、搜索框快捷键、滚动定位与 `Escape` 捕获逻辑。
 */
export function useDropdownNavigation<T extends string | number>(
  config: UseDropdownNavigationOptions<T>,
) {
  const activeIndex = ref<number>(-1)

  function optionId(idx: number): string {
    return `${config.optionIdPrefix}-${idx}`
  }

  /**
   * 受控设置当前活动项索引（用于指针悬停/聚焦同步高亮）。
   * 越界索引、禁用项与分隔线会被忽略，与键盘导航保持同一可激活项约束。
   */
  function setActiveIndex(index: number) {
    if (toValue(config.disabled)) return
    const opt = toValue(config.visibleOptions)[index]
    if (!opt || opt.disabled || opt.separator) return
    activeIndex.value = index
  }

  const activeOptionId = computed(() => {
    const list = toValue(config.visibleOptions)
    const idx = activeIndex.value
    if (idx < 0 || idx >= list.length) return undefined
    const opt = list[idx]
    if (!opt || opt.separator || opt.disabled) return undefined
    return optionId(idx)
  })

  function syncActiveIndex() {
    const list = toValue(config.visibleOptions)
    const selected = toValue(config.selectedKey)
    if (selected !== null && selected !== undefined) {
      const idx = list.findIndex((opt) => opt.key === selected && !opt.disabled && !opt.separator)
      if (idx >= 0) {
        activeIndex.value = idx
        return
      }
    }
    activeIndex.value = list.findIndex((opt) => !opt.disabled && !opt.separator)
  }

  function scrollActiveIntoView() {
    void nextTick(() => {
      if (!config.isOpen.value) return
      const activeEl = config.panelRef.value?.querySelector<HTMLElement>('[data-active="true"]')
      activeEl?.scrollIntoView?.({ block: 'nearest' })
    })
  }

  watch(
    [() => toValue(config.selectedKey), () => toValue(config.visibleOptions)],
    () => syncActiveIndex(),
    { immediate: true },
  )

  watch(config.isOpen, (open) => {
    if (open) {
      syncActiveIndex()
      scrollActiveIntoView()
      if (toValue(config.showSearchInput)) {
        void nextTick(() => config.searchInputEl.value?.focus({ preventScroll: true }))
      }
    }
  })

  watch(activeIndex, () => {
    if (config.isOpen.value) {
      scrollActiveIntoView()
    }
  })

  // 展开态在 window capture 阶段拦截 Escape，覆盖 Safari 非聚焦按钮点击及点击面板滚动条/外边距场景，并归还焦点至触发器
  const openWindowTarget = computed(() =>
    config.isOpen.value && typeof window !== 'undefined' ? window : null,
  )
  useEventListener(
    openWindowTarget,
    'keydown',
    (event: KeyboardEvent) => {
      if (!config.isOpen.value || event.key !== 'Escape') return
      if (!config.getRootElement()?.isConnected) return
      config.onCloseAndRestoreFocus(event)
    },
    { capture: true },
  )

  function moveBy(step: number) {
    const list = toValue(config.visibleOptions)
    const len = list.length
    if (len === 0) return
    let idx = activeIndex.value
    for (let i = 0; i < len; i++) {
      idx = (idx + step + len) % len
      const opt = list[idx]
      if (opt && !opt.disabled && !opt.separator) {
        activeIndex.value = idx
        return
      }
    }
  }

  function moveToFirst() {
    const list = toValue(config.visibleOptions)
    for (let i = 0; i < list.length; i++) {
      const opt = list[i]
      if (opt && !opt.disabled && !opt.separator) {
        activeIndex.value = i
        return
      }
    }
  }

  function moveToLast() {
    const list = toValue(config.visibleOptions)
    for (let i = list.length - 1; i >= 0; i--) {
      const opt = list[i]
      if (opt && !opt.disabled && !opt.separator) {
        activeIndex.value = i
        return
      }
    }
  }

  /** 非搜索态将 DOM 焦点迁移至当前高亮选项，保证菜单/列表框的单焦点与屏幕阅读器语义 */
  function focusActiveOption() {
    if (toValue(config.showSearchInput)) return
    void nextTick(() => {
      if (!config.isOpen.value) return
      config.panelRef.value
        ?.querySelector<HTMLElement>('[data-active="true"]')
        ?.focus({ preventScroll: true })
    })
  }

  function onTriggerKeydown(event: KeyboardEvent) {
    if (toValue(config.disabled)) return
    const key = event.key
    if (!config.isOpen.value) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' ', 'Spacebar'].includes(key)) {
        event.preventDefault()
        config.isOpen.value = true
        focusActiveOption()
      }
      return
    }

    switch (key) {
      case 'ArrowDown':
        event.preventDefault()
        moveBy(1)
        focusActiveOption()
        return
      case 'ArrowUp':
        event.preventDefault()
        moveBy(-1)
        focusActiveOption()
        return
      case 'Home':
        event.preventDefault()
        moveToFirst()
        focusActiveOption()
        return
      case 'End':
        event.preventDefault()
        moveToLast()
        focusActiveOption()
        return
      case 'Enter':
      case ' ':
      case 'Spacebar': {
        const target = event.target as HTMLElement | null
        if (
          target?.closest?.('.dropdown-item') ||
          target?.closest?.('.dropdown-search-input') ||
          target?.closest?.('.dropdown-expand-btn')
        ) {
          return
        }
        event.preventDefault()
        const activeOpt = toValue(config.visibleOptions)[activeIndex.value]
        if (activeOpt) config.onSelectOption(activeOpt)
        return
      }
      case 'Escape':
        config.onCloseAndRestoreFocus(event)
        return
      case 'Tab': {
        const target = event.target as HTMLElement | null
        if (
          !event.shiftKey &&
          toValue(config.isTruncated) &&
          target?.closest?.('.dropdown-search-input')
        ) {
          return
        }
        config.isOpen.value = false
        return
      }
    }
  }

  function onSearchKeydown(event: KeyboardEvent) {
    if (event.isComposing || event.key === 'Process') return
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        event.stopPropagation()
        moveBy(1)
        return
      case 'ArrowUp':
        event.preventDefault()
        event.stopPropagation()
        moveBy(-1)
        return
      case 'Home':
      case 'End':
        // 保留输入框原生光标首尾移动，避免冒泡触发列表首尾跳转
        event.stopPropagation()
        return
      case 'Enter': {
        event.preventDefault()
        event.stopPropagation()
        const activeOpt = toValue(config.visibleOptions)[activeIndex.value]
        if (activeOpt) config.onSelectOption(activeOpt)
        return
      }
      case 'Escape':
        config.onCloseAndRestoreFocus(event)
        return
    }
  }

  return {
    /** 当前活动项索引（只读；通过键盘导航或 `setActiveIndex` 变更） */
    activeIndex: readonly(activeIndex),
    activeOptionId,
    optionId,
    setActiveIndex,
    onTriggerKeydown,
    onSearchKeydown,
  }
}
