import { describe, it, expect, beforeEach, vi } from 'vite-plus/test'
import { notifyAuthSuccess, notifySessionReset } from '@/api/client'
import { useAuth } from '@/composables/useAuth'
import {
  useSearchHistory,
  SEARCH_HISTORY_KEY,
  MAX_SEARCH_HISTORY,
  getSearchHistoryStorageKey,
  type SearchHistoryItem,
} from '@/composables/useSearchHistory'

describe('useSearchHistory', () => {
  beforeEach(() => {
    localStorage.clear()
    const { authRequired, authenticated, role, userId } = useAuth()
    authRequired.value = false
    authenticated.value = true
    role.value = 'admin'
    userId.value = ''
    const { clearHistory } = useSearchHistory()
    clearHistory()
  })

  it('uses standard comic-shelf key convention', () => {
    expect(SEARCH_HISTORY_KEY).toBe('comic-shelf:search-history:v1')
  })

  it('initializes with empty history', () => {
    const { history } = useSearchHistory()
    expect(history.value).toEqual([])
  })

  it('adds history items and trims whitespace', () => {
    const { history, addHistory } = useSearchHistory()

    addHistory('  东方Project  ')
    expect(history.value.length).toBe(1)
    expect(history.value[0]?.query).toBe('东方Project')
    expect(history.value[0]?.command).toBeNull()

    // 空字符串被安全忽略
    addHistory('   ')
    expect(history.value.length).toBe(1)
  })

  it('records slash commands with arguments', () => {
    const { history, addHistory } = useSearchHistory()

    addHistory('不要啊', 'dialogue')
    expect(history.value.length).toBe(1)
    expect(history.value[0]?.query).toBe('不要啊')
    expect(history.value[0]?.command).toBe('dialogue')

    addHistory('水龙敬', 'author')
    expect(history.value.length).toBe(2)
    expect(history.value[0]?.query).toBe('水龙敬')
    expect(history.value[0]?.command).toBe('author')

    addHistory('纯爱', 'tag')
    expect(history.value.length).toBe(3)
    expect(history.value[0]?.query).toBe('纯爱')
    expect(history.value[0]?.command).toBe('tag')
  })

  it('ignores random action command', () => {
    const { history, addHistory } = useSearchHistory()

    addHistory('随手翻', 'random')
    expect(history.value.length).toBe(0)
  })

  it('deduplicates and bumps to top (LRU behavior)', () => {
    const { history, addHistory } = useSearchHistory()

    addHistory('纯爱')
    addHistory('牛头人')
    addHistory('纯爱')

    expect(history.value.length).toBe(2)
    expect(history.value[0]?.query).toBe('纯爱')
    expect(history.value[1]?.query).toBe('牛头人')

    // 同名不同命令视为不同历史项
    addHistory('纯爱', 'dialogue')
    expect(history.value.length).toBe(3)
    expect(history.value[0]?.query).toBe('纯爱')
    expect(history.value[0]?.command).toBe('dialogue')
  })

  it('strictly caps at MAX_SEARCH_HISTORY (8 items)', () => {
    const { history, addHistory } = useSearchHistory()

    for (let i = 1; i <= 12; i++) {
      addHistory(`关键词 ${i}`)
    }

    expect(history.value.length).toBe(MAX_SEARCH_HISTORY)
    expect(history.value[0]?.query).toBe('关键词 12')
    expect(history.value[MAX_SEARCH_HISTORY - 1]?.query).toBe('关键词 5')
  })

  it('removes single item by ID and clears all', () => {
    const { history, addHistory, removeHistory, clearHistory } = useSearchHistory()

    addHistory('项一')
    addHistory('项二')
    const itemToRemove = history.value.find((item) => item.query === '项一')!
    expect(itemToRemove).toBeDefined()

    removeHistory(itemToRemove.id)
    expect(history.value.length).toBe(1)
    expect(history.value[0]?.query).toBe('项二')

    clearHistory()
    expect(history.value.length).toBe(0)
  })

  it('truncates excessively long queries to MAX_QUERY_LENGTH (100)', () => {
    const { history, addHistory } = useSearchHistory()

    const hugeQuery = 'a'.repeat(250)
    addHistory(hugeQuery)

    expect(history.value.length).toBe(1)
    expect(history.value[0]?.query.length).toBe(100)
    expect(history.value[0]?.query).toBe('a'.repeat(100))
  })

  it('gracefully recovers when localStorage contains non-array corrupted data or bad items', () => {
    const { history, addHistory } = useSearchHistory()

    // 模拟脏数据写入非数组
    ;(history as unknown as { value: unknown }).value = { corrupted: true }

    addHistory('正常关键词')
    expect(Array.isArray(history.value)).toBe(true)
    expect(history.value.length).toBe(1)
    expect(history.value[0]?.query).toBe('正常关键词')

    // 模拟数组中混入 null、数字、缺失必要字段、NaN 时间戳或非法指令对象的伪造对象
    ;(history as unknown as { value: unknown }).value = [
      null,
      123,
      { id: '1', missingQuery: true },
      { id: 'bad-nan', query: '无效时间戳', timestamp: NaN },
      { id: 'bad-cmd', query: '非法指令对象', timestamp: 12345, command: { fake: true } },
      { id: 'good', query: '完好数据', timestamp: 12345 },
    ]

    addHistory('新写入项')
    expect(history.value.length).toBe(2)
    expect(history.value[0]?.query).toBe('新写入项')
    expect(history.value[1]?.query).toBe('完好数据')
  })

  it('ignores slash command prefixes when no command is active', () => {
    const { history, addHistory } = useSearchHistory()

    addHistory('/')
    expect(history.value.length).toBe(0)

    addHistory('/unknown_cmd')
    expect(history.value.length).toBe(0)

    // 当 command 明确激活时，即使 query 包含前缀也不受拦截
    addHistory('/车号测试', 'id')
    expect(history.value.length).toBe(1)
    expect(history.value[0]?.query).toBe('/车号测试')
  })

  it('performs case-insensitive deduplication and updates to latest casing', () => {
    const { history, addHistory } = useSearchHistory()

    addHistory('One Piece')
    addHistory('one piece')

    expect(history.value.length).toBe(1)
    expect(history.value[0]?.query).toBe('one piece')
  })

  it('isolates search history per userId and never leaks curator queries to guest', () => {
    const { authRequired, authenticated, role, userId } = useAuth()
    const { history, addHistory } = useSearchHistory()

    // 1. Curator records private search query
    authRequired.value = true
    authenticated.value = true
    role.value = 'admin'
    userId.value = 'curator'
    addHistory('私密藏书关键词', 'dialogue')

    expect(history.value.map((i) => i.query)).toEqual(['私密藏书关键词'])
    expect(localStorage.getItem(getSearchHistoryStorageKey('curator', 'admin'))).toContain(
      '私密藏书关键词',
    )

    // 2. Logout / session reset clears reactive history without wiping curator storage
    authenticated.value = false
    role.value = 'unauthorized'
    userId.value = ''
    notifySessionReset()
    expect(history.value).toEqual([])
    addHistory('未登录不应写入')
    expect(history.value).toEqual([])

    // 3. Guest logs in on same browser -> must see clean guest bucket, zero curator queries
    authenticated.value = true
    role.value = 'guest'
    userId.value = 'guest:5'
    notifyAuthSuccess()
    expect(history.value).toEqual([])

    addHistory('访客公开检索')
    expect(history.value.map((i) => i.query)).toEqual(['访客公开检索'])
    expect(localStorage.getItem(getSearchHistoryStorageKey('guest:5', 'guest'))).toContain(
      '访客公开检索',
    )

    // 4. Curator logs back in -> restores own isolated history without guest queries
    role.value = 'admin'
    userId.value = 'curator'
    notifySessionReset()
    notifyAuthSuccess()
    expect(history.value.map((i) => i.query)).toEqual(['私密藏书关键词'])
  })

  it('preserves legacy search history key across cold-start userId hydration in no-auth single-user mode', () => {
    const { authRequired, authenticated, role, userId } = useAuth()
    const { history, addHistory } = useSearchHistory()

    authRequired.value = false
    authenticated.value = true
    role.value = 'admin'
    userId.value = ''

    addHistory('单人模式历史词')
    expect(localStorage.getItem(SEARCH_HISTORY_KEY)).toContain('单人模式历史词')

    // Cold-start authStatus hydrates userId from '' -> 'curator' while authRequired stays false
    userId.value = 'curator'
    expect(getSearchHistoryStorageKey('curator', 'admin', false)).toBe(SEARCH_HISTORY_KEY)
    expect(history.value.map((i) => i.query)).toEqual(['单人模式历史词'])
  })

  it('never persists invalid history items to localStorage before sanitization', () => {
    const { history } = useSearchHistory()
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')

    history.value = [
      { id: 'ok', query: '合法词', timestamp: 1 },
      { id: 'bad', query: '', timestamp: 'oops' } as unknown as SearchHistoryItem,
    ]

    expect(history.value).toEqual([{ id: 'ok', query: '合法词', timestamp: 1 }])
    for (const [, rawValue] of setItemSpy.mock.calls) {
      expect(rawValue).not.toContain('oops')
    }
  })
})
