import { computed, ref, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue'
import type { DropdownOption } from '@/types'

export const DEFAULT_SEARCH_THRESHOLD = 12
export const DEFAULT_RENDER_LIMIT = 60

/**
 * 下拉搜索过滤与渲染窗口配置。
 */
export interface UseDropdownSearchOptions<T extends string | number> {
  /** 原始下拉选项列表 */
  options: MaybeRefOrGetter<DropdownOption<T>[]>
  /** 当前选中值（用于在未搜索截断时保证已选项落入首屏窗口） */
  selectedKey: MaybeRefOrGetter<T | null | undefined>
  /** 下拉面板是否展开 */
  isOpen: Ref<boolean>
  /** 是否开启搜索能力 */
  searchable: MaybeRefOrGetter<boolean>
  /** 显示搜索框的最小选项阈值（默认 12） */
  searchThreshold?: MaybeRefOrGetter<number>
  /** 单次最大渲染条数上限（默认 60；传入 `<= 0` 表示不截断） */
  renderLimit?: MaybeRefOrGetter<number>
  /**
   * 可选自定义过滤函数 getter（例如精确话号置顶）。
   * 必须通过零参 getter 返回函数，避免函数值本身被误当成 getter 调用。
   */
  filterOptions?: () =>
    | ((options: DropdownOption<T>[], query: string) => DropdownOption<T>[])
    | undefined
}

/**
 * 封装 `AppDropdown` 的关键词搜索过滤与超长列表渲染窗口裁剪逻辑。
 *
 * - 当 `searchable` 开启且非分隔线选项数超过阈值时展示搜索框；
 * - 超出 `renderLimit` 时默认只渲染有限窗口（未搜索时优先把当前选中项纳入窗口），
 *   用户可通过输入关键词过滤或点击「展开全部」查看余量条目；
 * - 面板关闭时自动重置搜索词与展开状态。
 */
export function useDropdownSearch<T extends string | number>(config: UseDropdownSearchOptions<T>) {
  const searchQuery = ref('')
  const isExpandedAll = ref(false)

  const selectableCount = computed(
    () => toValue(config.options).filter((opt) => !opt.separator).length,
  )

  const showSearchInput = computed(() => {
    if (!toValue(config.searchable)) return false
    const threshold = toValue(config.searchThreshold) ?? DEFAULT_SEARCH_THRESHOLD
    return selectableCount.value > threshold
  })

  const filteredOptions = computed<DropdownOption<T>[]>(() => {
    const list = toValue(config.options)
    const rawQuery = searchQuery.value
    const q = rawQuery.trim().toLowerCase()
    if (!showSearchInput.value || !q) return list

    const customFilter = config.filterOptions?.()
    if (customFilter) {
      return customFilter(list, rawQuery)
    }

    return list.filter((opt) => {
      if (opt.separator) return false
      const haystack = `${opt.label} ${opt.sub ?? ''} ${opt.hint ?? ''}`.toLowerCase()
      return haystack.includes(q)
    })
  })

  const effectiveLimit = computed(() => {
    const limit = toValue(config.renderLimit) ?? DEFAULT_RENDER_LIMIT
    return limit > 0 ? limit : Infinity
  })

  const visibleOptions = computed<DropdownOption<T>[]>(() => {
    const list = filteredOptions.value
    const limit = effectiveLimit.value
    if (isExpandedAll.value || list.length <= limit) {
      return list
    }

    const q = searchQuery.value.trim()
    if (q) {
      return list.slice(0, limit)
    }

    const selected = toValue(config.selectedKey)
    const selectedIdx =
      selected !== null && selected !== undefined
        ? list.findIndex((opt) => opt.key === selected)
        : -1
    if (selectedIdx < limit) {
      return list.slice(0, limit)
    }

    const topContextOffset = Math.floor(limit / 3)
    const start = Math.min(list.length - limit, Math.max(0, selectedIdx - topContextOffset))
    return list.slice(start, start + limit)
  })

  const hiddenCount = computed(() =>
    Math.max(0, filteredOptions.value.length - visibleOptions.value.length),
  )

  const isTruncated = computed(() => hiddenCount.value > 0)

  function expandAll() {
    isExpandedAll.value = true
  }

  function resetSearch() {
    searchQuery.value = ''
    isExpandedAll.value = false
  }

  watch(searchQuery, () => {
    isExpandedAll.value = false
  })

  watch(config.isOpen, (open) => {
    if (!open) {
      resetSearch()
    }
  })

  return {
    searchQuery,
    showSearchInput,
    visibleOptions,
    hiddenCount,
    isTruncated,
    expandAll,
  }
}
