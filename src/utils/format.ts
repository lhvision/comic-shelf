/**
 * @file format.ts
 * @description 纸间全站数据大小与文本呈现格式化工具集（含本地收录成功提示文案）。
 */

const SECONDS_TIMESTAMP_CUTOFF = 1e11
const MS_PER_SECOND = 1000
const SECONDS_PER_MINUTE = 60
const SECONDS_PER_HOUR = 60 * SECONDS_PER_MINUTE
const SECONDS_PER_DAY = 24 * SECONDS_PER_HOUR
const RELATIVE_DATE_CUTOFF_DAYS = 30

/**
 * 本地收录成功提示：标题 + 车号印章；有页数时附带页数。
 * 网页上传刚建档时 `page_count` 可能仍为 0，此时不谎报页数。
 *
 * @param meta 刚收录作品的标题、车号与页数
 * @param kindLabel 可选品类前缀，如 `PDF 漫画`
 * @returns 如 `已收录 PDF 漫画《缇雅拆帧》（LOC_tiya-frames，共 12 页）`
 */
export function formatLocalImportToast(
  meta: {
    title: string
    display_id: string
    page_count: number
  },
  kindLabel?: string,
): string {
  const pages = meta.page_count > 0 ? `，共 ${meta.page_count} 页` : ''
  const kind = kindLabel?.trim() ? ` ${kindLabel.trim()}` : ''
  return `已收录${kind}《${meta.title}》（${meta.display_id}${pages}）`
}

/**
 * 格式化字节大小为人类可读格式（如 "512 B"、"1.0 KB"、"3.4 MB"、"4.5 GB"）。
 *
 * @param bytes 字节数
 * @returns 格式化后的带单位文本
 */
export function formatBytes(bytes: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const k = 1024
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), units.length - 1)
  const val = bytes / k ** i
  return `${val < 10 && i > 0 ? val.toFixed(1) : Math.round(val)} ${units[i]}`
}

/** Temporal.Instant 可表示的最大 Unix 毫秒时间戳绝对值（±10^8 天） */
export const MAX_TEMPORAL_EPOCH_MS = 8.64e15
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
const LEGACY_SPACE_UTC_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/
const ISO_OFFSET_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}[ T]\d{2}(?::\d{2}(?::\d{2}(?:\.\d+)?)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)(?:\[[^\]]+\])*$/i
const ISO_NAIVE_DATETIME_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/

/**
 * 将各类日期输入（ISO 8601 字符串、秒/毫秒时间戳、带空格服务端历史时间串）解析为 UTC 毫秒时间戳。
 * 基于基线原生的 Temporal API 严格解析，避免 Date.parse 的隐式时区与历法溢出陷阱。
 *
 * @param val 日期字符串、数字时间戳或 null/undefined
 * @returns 毫秒时间戳，解析失败返回 0
 */
export function parseDateToMs(val: string | number | null | undefined): number {
  if (!val) return 0
  const rawStr = typeof val === 'string' ? val.trim() : ''
  if (typeof val === 'string' && !rawStr) return 0

  const numericVal =
    typeof val === 'number' ? val : /^\d+$/.test(rawStr) ? Number.parseInt(rawStr, 10) : null
  if (numericVal !== null) {
    if (!Number.isFinite(numericVal) || numericVal <= 0) return 0
    const ms = numericVal < SECONDS_TIMESTAMP_CUTOFF ? numericVal * MS_PER_SECOND : numericVal
    return ms <= MAX_TEMPORAL_EPOCH_MS ? ms : 0
  }

  // 纯日期 YYYY-MM-DD 按 UTC 零点对齐并严格校验历法合法性（拒绝 2026-02-30 类溢出）
  if (ISO_DATE_ONLY_RE.test(rawStr)) {
    try {
      return Temporal.PlainDate.from(rawStr, { overflow: 'reject' }).toZonedDateTime('UTC')
        .epochMilliseconds
    } catch {
      return 0
    }
  }

  // 服务端历史空格时间串（"YYYY-MM-DD HH:MM:SS(.sss)"）明确按 UTC 解析
  if (LEGACY_SPACE_UTC_RE.test(rawStr)) {
    try {
      return Temporal.Instant.from(`${rawStr.replace(' ', 'T')}Z`).epochMilliseconds
    } catch {
      return 0
    }
  }

  // 带 Z 或显式时区偏移的 ISO Instant：解析失败直接返回 0，防止滑落至 Date.parse 触发历法溢出
  if (ISO_OFFSET_DATETIME_RE.test(rawStr)) {
    try {
      return Temporal.Instant.from(rawStr).epochMilliseconds
    } catch {
      return 0
    }
  }

  // 无偏移本地 ISO 日期时间按客户端当前时区解释
  if (ISO_NAIVE_DATETIME_RE.test(rawStr)) {
    try {
      return Temporal.PlainDateTime.from(rawStr.replace(' ', 'T'), {
        overflow: 'reject',
      }).toZonedDateTime(Temporal.Now.timeZoneId()).epochMilliseconds
    } catch {
      return 0
    }
  }

  const fallbackMs = Date.parse(rawStr)
  return Number.isNaN(fallbackMs) ? 0 : fallbackMs
}

/**
 * 格式化时间为本地客户端可读的年月日时分秒（如 "2026-10-17 16:48:31"）。
 *
 * @param val 日期输入（ISO 串、时间戳或 Date）
 * @returns 格式化后的本地时间字符串，非法输入返回空字符串
 */
export function formatDateTime(val: string | number | Date | null | undefined): string {
  if (!val) return ''
  const ms = val instanceof Date ? val.getTime() : parseDateToMs(val)
  if (!ms || !Number.isFinite(ms) || Math.abs(ms) > MAX_TEMPORAL_EPOCH_MS) return ''
  try {
    return Temporal.Instant.fromEpochMilliseconds(Math.trunc(ms))
      .toZonedDateTimeISO(Temporal.Now.timeZoneId())
      .toPlainDateTime()
      .toString({ smallestUnit: 'second', roundingMode: 'trunc' })
      .replace('T', ' ')
  } catch {
    return ''
  }
}

/**
 * 格式化时间为相对于当前客户端时间的人性化描述（如 "刚刚"、"5 分钟前"、"2 小时前"）。
 *
 * @param val 日期输入（ISO 串、时间戳或 Date）
 * @returns 相对时间文本
 */
export function formatRelativeTime(val: string | number | Date | null | undefined): string {
  if (!val) return '从未'
  const ms = val instanceof Date ? val.getTime() : parseDateToMs(val)
  if (!ms) return '从未'
  const now = Date.now()
  const diffSec = Math.floor((now - ms) / MS_PER_SECOND)

  if (diffSec < SECONDS_PER_MINUTE) return '刚刚'
  if (diffSec < SECONDS_PER_HOUR) return `${Math.floor(diffSec / SECONDS_PER_MINUTE)} 分钟前`
  if (diffSec < SECONDS_PER_DAY) return `${Math.floor(diffSec / SECONDS_PER_HOUR)} 小时前`
  const days = Math.floor(diffSec / SECONDS_PER_DAY)
  if (days < RELATIVE_DATE_CUTOFF_DAYS) return `${days} 天前`
  return formatDateTime(ms).slice(0, 10)
}
