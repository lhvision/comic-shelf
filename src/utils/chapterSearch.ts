/**
 * 章节搜索匹配工具（复用于章节切换条跳话浮层与维护弹窗目标章节下拉）。
 */

import type { DropdownOption } from '@/types'

/**
 * 将章节列表投影为维护弹窗使用的下拉选项。
 *
 * @param chapters 章节列表（含全局页码统计）。
 * @param pageCountLabel 页数提示前缀（追加弹窗「当前」/ 重订弹窗「现有」）。
 * @returns 章节下拉选项数组。
 */
export function buildChapterDropdownOptions(
  chapters: readonly { id: string; index: number; title: string; page_count: number }[] | undefined,
  pageCountLabel: '当前' | '现有',
): DropdownOption<string>[] {
  return (chapters ?? []).map((ch) => ({
    key: ch.id,
    label: `第 ${ch.index} 话：${ch.title}`,
    hint: `${pageCountLabel} ${ch.page_count} 页`,
  }))
}

/**
 * 解析查询词中的精确话号（支持纯数字以及「第 N 话 / 話」形态）。
 *
 * @param trimmedLowerQuery 已去首尾空白并转小写的查询词。
 * @returns 精确话号数字；非精确话号形态时返回 `null`。
 */
export function parseExactChapterOrdinal(trimmedLowerQuery: string): number | null {
  if (!trimmedLowerQuery) return null
  const numericMatch = trimmedLowerQuery.match(/\d+/)?.[0]
  if (!numericMatch) return null
  return /^\d+$/.test(trimmedLowerQuery.replace(/^第|話$|话$/g, '').trim())
    ? Number(numericMatch)
    : null
}

/**
 * 按话号（含「第 N 话 / 話」精确置顶）与标题关键词过滤章节列表。
 *
 * @param items 待过滤的列表项。
 * @param query 原始查询词。
 * @param getChapter 提取每项对应章节序数与标题的投影函数。
 * @returns 精确话号置顶后的匹配结果列表；空查询时原样返回。
 */
export function filterChapterItems<T>(
  items: readonly T[],
  query: string,
  getChapter: (item: T) => { index: number; title: string },
): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...items]

  const exactOrdinal = parseExactChapterOrdinal(q)
  const exactMatches: T[] = []
  const matches: T[] = []

  for (const item of items) {
    const { index, title } = getChapter(item)
    if (exactOrdinal !== null && index === exactOrdinal) {
      exactMatches.push(item)
      continue
    }
    if (String(index).includes(q) || title.toLowerCase().includes(q)) {
      matches.push(item)
    }
  }

  return exactMatches.length > 0 ? [...exactMatches, ...matches] : matches
}

/**
 * 为章节下拉选项构建按话号（精确置顶）与标题过滤的函数。
 *
 * @param chapters 章节列表（仅需 `id`、`index`、`title`）。
 * @param options 待过滤的下拉选项数组。
 * @param query 原始查询词。
 * @returns 精确话号置顶后的匹配下拉选项列表。
 */
export function filterChapterDropdownOptions<T extends { key: string; label: string }>(
  chapters: readonly { id: string; index: number; title: string }[] | undefined,
  options: readonly T[],
  query: string,
): T[] {
  const byId = new Map((chapters ?? []).map((ch) => [ch.id, ch]))
  return filterChapterItems(options, query, (opt) => {
    const ch = byId.get(opt.key)
    return ch ? { index: ch.index, title: ch.title } : { index: -1, title: opt.label }
  })
}
