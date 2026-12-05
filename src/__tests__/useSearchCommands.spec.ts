import { describe, it, expect, vi } from 'vite-plus/test'
import { effectScope, nextTick, ref } from 'vue'
import { useSearchCommands, AVAILABLE_COMMANDS } from '@/composables/useSearchCommands'

describe('useSearchCommands', () => {
  it('initializes with default empty state', () => {
    const scope = effectScope()
    scope.run(() => {
      const { rawInput, activeCommand, isMenuOpen, menuFocusedIndex } = useSearchCommands()

      expect(rawInput.value).toBe('')
      expect(activeCommand.value).toBeNull()
      expect(isMenuOpen.value).toBe(false)
      expect(menuFocusedIndex.value).toBe(0)
    })
    scope.stop()
  })

  it('filters commands when typing slash token', () => {
    const scope = effectScope()
    scope.run(() => {
      const { rawInput, filteredCommands } = useSearchCommands()

      rawInput.value = '/'
      expect(filteredCommands.value.length).toBe(AVAILABLE_COMMANDS.length)

      rawInput.value = '/d'
      expect(filteredCommands.value.some((c) => c.id === 'dialogue')).toBe(true)

      rawInput.value = '/作者'
      expect(filteredCommands.value.length).toBe(1)
      expect(filteredCommands.value[0]?.id).toBe('author')
    })
    scope.stop()
  })

  it('switches to dialogue command chip mode', () => {
    const scope = effectScope()
    scope.run(() => {
      const { rawInput, activeCommand, selectCommand, clearCommand } = useSearchCommands()

      const dialogueCmd = AVAILABLE_COMMANDS.find((c) => c.id === 'dialogue')!
      selectCommand(dialogueCmd)

      expect(activeCommand.value).toBe('dialogue')
      expect(rawInput.value).toBe('')

      rawInput.value = '最后的波纹'
      expect(rawInput.value).toBe('最后的波纹')

      clearCommand()
      expect(activeCommand.value).toBeNull()
      expect(rawInput.value).toBe('')
    })
    scope.stop()
  })

  it('exits command chip mode on Backspace when input is empty', () => {
    const scope = effectScope()
    scope.run(() => {
      const { activeCommand, selectCommand, handleKeydown } = useSearchCommands()

      const dialogueCmd = AVAILABLE_COMMANDS.find((c) => c.id === 'dialogue')!
      selectCommand(dialogueCmd)
      expect(activeCommand.value).toBe('dialogue')

      // 输入框为空时按 Backspace
      const prevented = handleKeydown({
        key: 'Backspace',
        preventDefault: vi.fn<() => void>(),
      } as unknown as KeyboardEvent)

      expect(prevented).toBe(true)
      expect(activeCommand.value).toBeNull()
    })
    scope.stop()
  })

  it('triggers onRandom callback for random action command', () => {
    const onRandom = vi.fn<() => void>()
    const scope = effectScope()
    scope.run(() => {
      const { selectCommand, activeCommand, rawInput } = useSearchCommands({ onRandom })

      const randomCmd = AVAILABLE_COMMANDS.find((c) => c.id === 'random')!
      selectCommand(randomCmd)

      expect(onRandom).toHaveBeenCalledTimes(1)
      expect(activeCommand.value).toBeNull()
      expect(rawInput.value).toBe('')
    })
    scope.stop()
  })

  it('does not intercept keyboard events during IME composition', () => {
    const scope = effectScope()
    scope.run(() => {
      const { rawInput, isMenuOpen, handleKeydown } = useSearchCommands()
      rawInput.value = '/t'
      isMenuOpen.value = true

      // 正在输入法组合字合成中 (isComposing = true)
      const prevented = handleKeydown({
        key: 'Enter',
        isComposing: true,
        preventDefault: vi.fn<() => void>(),
      } as unknown as KeyboardEvent)

      expect(prevented).toBe(false)

      // 微软拼音等 keyCode 229 合成状态
      const prevented229 = handleKeydown({
        key: 'ArrowDown',
        keyCode: 229,
        preventDefault: vi.fn<() => void>(),
      } as unknown as KeyboardEvent)

      expect(prevented229).toBe(false)
    })
    scope.stop()
  })

  it('handles cascading Escape dismiss properly', () => {
    const scope = effectScope()
    scope.run(() => {
      const isDropdownOpen = ref(true)
      const { activeCommand, rawInput, selectCommand, handleKeydown } = useSearchCommands({
        isDropdownOpen,
      })

      const dialogueCmd = AVAILABLE_COMMANDS.find((c) => c.id === 'dialogue')!
      selectCommand(dialogueCmd)
      rawInput.value = '战斗'

      // 第一级：外部浮层处于展开态，Escape 放行给外部浮层关闭
      const res1 = handleKeydown({
        key: 'Escape',
        preventDefault: vi.fn<() => void>(),
      } as unknown as KeyboardEvent)
      expect(res1).toBe(false)
      expect(activeCommand.value).toBe('dialogue')
      expect(rawInput.value).toBe('战斗')

      // 外部浮层已关闭
      isDropdownOpen.value = false

      // 第二级：输入框仍有文字，Escape 仅清空文本，保留命令胶囊
      const res2 = handleKeydown({
        key: 'Escape',
        preventDefault: vi.fn<() => void>(),
      } as unknown as KeyboardEvent)
      expect(res2).toBe(true)
      expect(activeCommand.value).toBe('dialogue')
      expect(rawInput.value).toBe('')

      // 第三级：输入框已空且无浮层，Escape 退出命令胶囊模式
      const res3 = handleKeydown({
        key: 'Escape',
        preventDefault: vi.fn<() => void>(),
      } as unknown as KeyboardEvent)
      expect(res3).toBe(true)
      expect(activeCommand.value).toBeNull()
    })
    scope.stop()
  })

  it('clamps menuFocusedIndex when filtered commands list shrinks', async () => {
    const scope = effectScope()
    await scope.run(async () => {
      const { rawInput, menuFocusedIndex, filteredCommands, navigateNext } = useSearchCommands()

      rawInput.value = '/'
      expect(filteredCommands.value.length).toBe(AVAILABLE_COMMANDS.length)

      // 连续导航至最后一项
      for (let i = 0; i < AVAILABLE_COMMANDS.length - 1; i++) {
        navigateNext()
      }
      expect(menuFocusedIndex.value).toBe(AVAILABLE_COMMANDS.length - 1)

      // 继续键入 'dia'，候选命令缩减至 1 项 (索引上限变为 0)
      rawInput.value = '/dia'
      await nextTick()

      expect(filteredCommands.value.length).toBe(1)
      expect(menuFocusedIndex.value).toBe(0)
    })
    scope.stop()
  })

  it('filters /标签 by alias t and bq and displays correct placeholder', () => {
    const scope = effectScope()
    scope.run(() => {
      const { rawInput, filteredCommands, selectCommand, activeCommand, currentPlaceholder } =
        useSearchCommands()

      expect(currentPlaceholder.value).toBe('标题 / 车号 · 键入 / 唤出指令')

      rawInput.value = '/t'
      expect(filteredCommands.value.some((c) => c.id === 'tag')).toBe(true)

      rawInput.value = '/bq'
      expect(filteredCommands.value.some((c) => c.id === 'tag')).toBe(true)

      const tagCmd = AVAILABLE_COMMANDS.find((c) => c.id === 'tag')!
      selectCommand(tagCmd)

      expect(activeCommand.value).toBe('tag')
      expect(currentPlaceholder.value).toBe('输入题材标签…')
    })
    scope.stop()
  })

  it('dispatches ArrowDown/ArrowUp/Enter/Tab/Escape/Space accurately while menu is open', () => {
    const scope = effectScope()
    scope.run(() => {
      const { rawInput, activeCommand, isMenuOpen, menuFocusedIndex, handleKeydown } =
        useSearchCommands()

      const makeEvent = (key: string) => {
        const preventDefault = vi.fn<() => void>()
        return {
          event: { key, preventDefault } as unknown as KeyboardEvent,
          preventDefault,
        }
      }

      rawInput.value = '/'
      isMenuOpen.value = true

      // ArrowDown / ArrowUp navigate focused index with preventDefault
      const down = makeEvent('ArrowDown')
      expect(handleKeydown(down.event)).toBe(true)
      expect(down.preventDefault).toHaveBeenCalledTimes(1)
      expect(menuFocusedIndex.value).toBe(1)

      const up = makeEvent('ArrowUp')
      expect(handleKeydown(up.event)).toBe(true)
      expect(up.preventDefault).toHaveBeenCalledTimes(1)
      expect(menuFocusedIndex.value).toBe(0)

      // Space does NOT confirm when rawInput is only '/'
      const spaceBare = makeEvent(' ')
      expect(handleKeydown(spaceBare.event)).toBe(false)
      expect(spaceBare.preventDefault).not.toHaveBeenCalled()
      expect(isMenuOpen.value).toBe(true)

      // Space confirms when rawInput has >1 chars (e.g. '/d')
      rawInput.value = '/d'
      const spaceConfirm = makeEvent(' ')
      expect(handleKeydown(spaceConfirm.event)).toBe(true)
      expect(spaceConfirm.preventDefault).toHaveBeenCalledTimes(1)
      expect(activeCommand.value).toBe('dialogue')
      expect(isMenuOpen.value).toBe(false)

      // Tab & Enter select focused command; Escape closes menu
      activeCommand.value = null
      rawInput.value = '/作者'
      isMenuOpen.value = true
      const tab = makeEvent('Tab')
      expect(handleKeydown(tab.event)).toBe(true)
      expect(tab.preventDefault).toHaveBeenCalledTimes(1)
      expect(activeCommand.value).toBe('author')

      activeCommand.value = null
      rawInput.value = '/标签'
      isMenuOpen.value = true
      const enter = makeEvent('Enter')
      expect(handleKeydown(enter.event)).toBe(true)
      expect(enter.preventDefault).toHaveBeenCalledTimes(1)
      expect(activeCommand.value).toBe('tag')

      activeCommand.value = null
      rawInput.value = '/'
      isMenuOpen.value = true
      const esc = makeEvent('Escape')
      expect(handleKeydown(esc.event)).toBe(true)
      expect(esc.preventDefault).toHaveBeenCalledTimes(1)
      expect(isMenuOpen.value).toBe(false)
    })
    scope.stop()
  })
})
