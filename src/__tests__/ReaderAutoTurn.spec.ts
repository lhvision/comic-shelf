import { describe, it, expect, beforeEach } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import ReaderSettingsPanel from '@/components/reader/ReaderSettingsPanel.vue'
import ReaderHud from '@/components/reader/ReaderHud.vue'
import {
  useReaderSettings,
  DEFAULT_SETTINGS,
  type ReaderSettings,
} from '@/composables/useReaderSettings'

describe('Reader AutoTurn Custom Seconds and Paused Icon', () => {
  beforeEach(() => {
    const { settings } = useReaderSettings()
    Object.assign(settings, DEFAULT_SETTINGS)
  })

  it('allows selecting presets and entering custom seconds in ReaderSettingsPanel for paged mode', async () => {
    const { settings } = useReaderSettings()
    settings.mode = 'vertical-paged'
    settings.autoTurn = true
    settings.autoTurnInterval = 10

    const wrapper = mount(ReaderSettingsPanel, {
      global: {
        stubs: {
          Teleport: true,
        },
      },
    })

    // Preset buttons and custom chip button
    const presetButtons = wrapper.findAll('.auto-turn-options button')
    expect(presetButtons.length).toBe(5) // 4 presets (5, 10, 15, 30) + 1 custom button
    expect(wrapper.find('.custom-chip-btn').text()).toBe('自定义…')

    // Click custom button to activate input
    await wrapper.find('.custom-chip-btn').trigger('click')

    const input = wrapper.find('.custom-interval-input')
    expect(input.exists()).toBe(true)

    // Set custom value to 25 seconds
    await input.setValue(25)
    await input.trigger('blur')

    expect(settings.autoTurnInterval).toBe(25)
    expect(wrapper.text()).toContain('每 25 秒切到下一屏')

    // Click preset 15秒 to switch back
    const btn15 = wrapper.findAll('.auto-turn-options button')[2]
    expect(btn15?.text()).toBe('15 秒')
    await btn15?.trigger('click')
    expect(settings.autoTurnInterval).toBe(15)
    expect(wrapper.find('.custom-chip-btn').exists()).toBe(true)
  })

  it('does not display autoTurn settings group in vertical-continuous mode in ReaderSettingsPanel', async () => {
    const { settings } = useReaderSettings()
    settings.mode = 'vertical-continuous'
    settings.autoTurn = true

    const wrapper = mount(ReaderSettingsPanel, {
      global: {
        stubs: {
          Teleport: true,
        },
      },
    })

    // AutoTurn settings group should be hidden for vertical-continuous mode
    expect(wrapper.find('.auto-turn-options').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('切到下一屏')
  })

  it('renders countdown number when autoTurn is active and pause icon when paused in ReaderHud', async () => {
    const wrapper = mount(ReaderHud, {
      props: {
        autoTurn: true,
        atLastGroup: false,
        autoTurnPaused: false,
        settingsOpen: false,
        autoTurnRemaining: 8,
        currentGroupLabel: '1',
        total: 20,
        prevIcon: 'arrow-left',
        nextIcon: 'arrow-right',
        canPrev: false,
        canNext: true,
        hidden: false,
      },
    })

    // Running state: displays remaining number 8
    expect(wrapper.find('.auto-turn-count').text()).toBe('8')
    expect(wrapper.find('.app-icon--pause').exists()).toBe(false)
    expect(wrapper.find('.auto-turn-countdown').attributes('data-paused')).toBe('false')

    // Paused state: displays play icon to resume
    await wrapper.setProps({
      autoTurnPaused: true,
    } as Record<string, unknown>)

    expect(wrapper.find('.auto-turn-count').exists()).toBe(false)
    expect(wrapper.find('.app-icon--play').exists()).toBe(true)
    expect(wrapper.find('.auto-turn-countdown').attributes('data-paused')).toBe('true')
  })

  it('emits toggleAutoTurnPause when countdown button is clicked', async () => {
    const wrapper = mount(ReaderHud, {
      props: {
        autoTurn: true,
        atLastGroup: false,
        autoTurnPaused: false,
        settingsOpen: false,
        autoTurnRemaining: 8,
        currentGroupLabel: '1',
        total: 20,
        prevIcon: 'arrow-left',
        nextIcon: 'arrow-right',
        canPrev: false,
        canNext: true,
        hidden: false,
      },
    })

    await wrapper.find('.auto-turn-countdown').trigger('click')
    expect(wrapper.emitted('toggleAutoTurnPause')).toBeTruthy()
  })

  it('renders reader circle AppButton nav controls and single indicator span in ReaderHud', async () => {
    const wrapper = mount(ReaderHud, {
      props: {
        autoTurn: false,
        atLastGroup: false,
        autoTurnPaused: false,
        settingsOpen: false,
        autoTurnRemaining: 0,
        currentGroupLabel: '10',
        total: 917,
        prevIcon: 'arrow-left',
        nextIcon: 'arrow-right',
        canPrev: false,
        canNext: true,
        hidden: false,
      },
    })

    const prevBtn = wrapper.find('.reader-page-indicator button[aria-label="上一屏"]')
    const nextBtn = wrapper.find('.reader-page-indicator button[aria-label="下一屏"]')
    expect(prevBtn.exists()).toBe(true)
    expect(nextBtn.exists()).toBe(true)
    expect(prevBtn.classes()).toEqual(
      expect.arrayContaining(['btn', 'btn-ghost', 'btn-md', 'btn-shape-circle', 'is-reader']),
    )
    expect(prevBtn.attributes('disabled')).toBeDefined()
    expect(nextBtn.attributes('disabled')).toBeUndefined()

    const indicatorSpans = wrapper.findAll('.reader-page-indicator > span')
    expect(indicatorSpans).toHaveLength(1)
    expect(indicatorSpans[0]?.text()).toBe('10 / 917')

    await nextBtn.trigger('click')
    expect(wrapper.emitted('next')).toHaveLength(1)

    await wrapper.setProps({ canPrev: true } as Record<string, unknown>)
    await prevBtn.trigger('click')
    expect(wrapper.emitted('prev')).toHaveLength(1)
  })
})

describe('useAutoTurn Composable - Discrete Paged AutoTurn State Machine', () => {
  it('runs countdown in paged mode and stops in vertical-continuous mode', async () => {
    const { useAutoTurn } = await import('@/composables/useAutoTurn')
    const { ref, reactive, computed } = await import('vue')

    const settings = reactive<ReaderSettings>({
      ...DEFAULT_SETTINGS,
      mode: 'vertical-paged',
      autoTurn: true,
      autoTurnInterval: 10,
    })

    const currentGroupIndex = ref(0)
    const lastGroupIndex = computed(() => 5)
    const settingsOpen = ref(false)
    const onAdvance = () => {}

    const auto = useAutoTurn({
      settings,
      currentGroupIndex,
      lastGroupIndex,
      settingsOpen,
      onAdvance,
    })

    expect(auto.autoTurnPaused.value).toBe(false)
    expect(auto.canAutoTurnRun()).toBe(true)

    // Toggle pause
    auto.toggleAutoTurnPause()
    expect(auto.autoTurnPaused.value).toBe(true)
    expect(auto.canAutoTurnRun()).toBe(false)

    // Resume
    auto.toggleAutoTurnPause()
    expect(auto.autoTurnPaused.value).toBe(false)
    expect(auto.canAutoTurnRun()).toBe(true)

    // In vertical-continuous mode, canAutoTurnRun is false by design
    settings.mode = 'vertical-continuous'
    expect(auto.canAutoTurnRun()).toBe(false)
  })

  it('resets paused state when autoTurn is disabled or mode switches to vertical-continuous', async () => {
    const { useAutoTurn } = await import('@/composables/useAutoTurn')
    const { reactive, ref, computed, nextTick } = await import('vue')

    const settings = reactive<ReaderSettings>({
      ...DEFAULT_SETTINGS,
      mode: 'vertical-paged',
      autoTurn: true,
      autoTurnInterval: 10,
    })

    const auto = useAutoTurn({
      settings,
      currentGroupIndex: ref(0),
      lastGroupIndex: computed(() => 5),
      settingsOpen: ref(false),
      onAdvance: () => {},
    })

    auto.toggleAutoTurnPause()
    expect(auto.autoTurnPaused.value).toBe(true)

    settings.autoTurn = false
    await nextTick()
    expect(auto.autoTurnPaused.value).toBe(false)

    settings.autoTurn = true
    await nextTick()
    expect(auto.autoTurnPaused.value).toBe(false)
    expect(auto.canAutoTurnRun()).toBe(true)

    auto.toggleAutoTurnPause()
    expect(auto.autoTurnPaused.value).toBe(true)
    settings.mode = 'vertical-continuous'
    await nextTick()
    expect(auto.autoTurnPaused.value).toBe(false)

    settings.mode = 'vertical-paged'
    await nextTick()
    expect(auto.autoTurnPaused.value).toBe(false)
    expect(auto.canAutoTurnRun()).toBe(true)
  })

  it('resets countdown when resetAutoTurnCountdown is called on user interaction in paged mode', async () => {
    const { useAutoTurn } = await import('@/composables/useAutoTurn')
    const { ref, reactive, computed } = await import('vue')

    const settings = reactive<ReaderSettings>({
      ...DEFAULT_SETTINGS,
      mode: 'horizontal',
      autoTurn: true,
      autoTurnInterval: 15,
    })

    const auto = useAutoTurn({
      settings,
      currentGroupIndex: ref(0),
      lastGroupIndex: computed(() => 5),
      settingsOpen: ref(false),
      onAdvance: () => {},
    })

    auto.autoTurnRemaining.value = 3
    auto.resetAutoTurnCountdown()
    expect(auto.autoTurnRemaining.value).toBe(15)
  })

  it('continues running during PiP in paged modes, pauses on pipBlocked, and stops on final PiP page', async () => {
    const { useAutoTurn } = await import('@/composables/useAutoTurn')
    const { ref, reactive, computed, nextTick } = await import('vue')

    const settings = reactive<ReaderSettings>({
      ...DEFAULT_SETTINGS,
      mode: 'horizontal',
      pagesPerView: 2,
      autoTurn: true,
      autoTurnInterval: 10,
    })

    const pipOpen = ref(true)
    const pipBlocked = ref(false)
    const atFinalPage = ref(false)

    const auto = useAutoTurn({
      settings,
      currentGroupIndex: ref(4),
      lastGroupIndex: computed(() => 4),
      settingsOpen: ref(false),
      pipOpen,
      pipBlocked,
      canAdvanceInPip: computed(() => !atFinalPage.value),
      onAdvance: () => {},
    })

    // Even when main window is already at lastGroupIndex (2-page spread), PiP still has a single page to advance
    expect(auto.canAutoTurnRun()).toBe(true)

    // Opening drawer or end view inside PiP pauses auto-turn
    pipBlocked.value = true
    await nextTick()
    expect(auto.canAutoTurnRun()).toBe(false)

    pipBlocked.value = false
    await nextTick()
    expect(auto.canAutoTurnRun()).toBe(true)

    // Reaching final page in PiP stops auto-turn
    atFinalPage.value = true
    expect(auto.canAutoTurnRun()).toBe(false)

    // Switching main browser tab to hidden keeps PiP auto-turn alive while pipOpen is true,
    // and pauses auto-turn once PiP closes
    atFinalPage.value = false
    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    })
    document.dispatchEvent(new Event('visibilitychange'))
    await nextTick()
    expect(auto.canAutoTurnRun()).toBe(true)

    pipOpen.value = false
    await nextTick()
    expect(auto.canAutoTurnRun()).toBe(false)

    if (originalVisibility) {
      Object.defineProperty(document, 'visibilityState', originalVisibility)
    } else {
      delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState
    }

    // Continuous mode remains exempt even while PiP is open
    pipOpen.value = true
    settings.mode = 'vertical-continuous'
    expect(auto.canAutoTurnRun()).toBe(false)
  })

  it('ignores toggleAutoTurnPause while filmstrip is open and avoids main chrome hide when pipBlocked clears', async () => {
    const { useAutoTurn } = await import('@/composables/useAutoTurn')
    const { ref, reactive, computed, nextTick } = await import('vue')
    const { vi } = await import('vite-plus/test')

    const settings = reactive<ReaderSettings>({
      ...DEFAULT_SETTINGS,
      mode: 'horizontal',
      autoTurn: true,
      autoTurnInterval: 10,
    })

    const filmstripOpen = ref(true)
    const pipOpen = ref(true)
    const pipBlocked = ref(true)
    const onScheduleChromeHide = vi.fn<() => void>()

    const auto = useAutoTurn({
      settings,
      currentGroupIndex: ref(0),
      lastGroupIndex: computed(() => 3),
      settingsOpen: ref(false),
      filmstripOpen,
      pipOpen,
      pipBlocked,
      canAdvanceInPip: computed(() => true),
      onAdvance: () => {},
      onScheduleChromeHide,
    })

    auto.toggleAutoTurnPause()
    expect(auto.autoTurnPaused.value).toBe(false)

    // Unblocking PiP drawer while PiP remains open does not schedule main window chrome hide
    pipBlocked.value = false
    await nextTick()
    expect(onScheduleChromeHide).not.toHaveBeenCalled()

    // Closing PiP schedules main window chrome hide
    pipOpen.value = false
    await nextTick()
    expect(onScheduleChromeHide).toHaveBeenCalledTimes(1)
  })

  it('ticks down, advances and resets sub-second phase cleanly on resetAutoTurnCountdown and stops on scope dispose', async () => {
    const { useAutoTurn } = await import('@/composables/useAutoTurn')
    const { computed, effectScope, reactive, ref } = await import('vue')
    const { vi } = await import('vite-plus/test')

    vi.useFakeTimers()
    try {
      const settings = reactive<ReaderSettings>({
        ...DEFAULT_SETTINGS,
        mode: 'vertical-paged',
        autoTurn: true,
        autoTurnInterval: 3,
      })
      const currentGroupIndex = ref(0)
      const onAdvance = vi.fn<() => void>(() => {
        currentGroupIndex.value += 1
      })

      const scope = effectScope()
      const auto = scope.run(() =>
        useAutoTurn({
          settings,
          currentGroupIndex,
          lastGroupIndex: computed(() => 2),
          settingsOpen: ref(false),
          onAdvance,
        }),
      )!

      auto.startAutoTurnCountdown()
      expect(auto.autoTurnRemaining.value).toBe(3)

      // Advance 1s -> remaining drops to 2
      vi.advanceTimersByTime(1000)
      expect(auto.autoTurnRemaining.value).toBe(2)

      // Advance 600ms mid-second, then reset: sub-second phase must restart from 0
      vi.advanceTimersByTime(600)
      auto.resetAutoTurnCountdown()
      expect(auto.autoTurnRemaining.value).toBe(3)

      // 500ms after reset must NOT tick (would have ticked at 400ms if phase leaked)
      vi.advanceTimersByTime(500)
      expect(auto.autoTurnRemaining.value).toBe(3)

      // Remaining 500ms completes first full second -> 2, then 2000ms completes countdown & advances
      vi.advanceTimersByTime(2500)
      expect(onAdvance).toHaveBeenCalledTimes(1)
      expect(currentGroupIndex.value).toBe(1)
      expect(auto.autoTurnRemaining.value).toBe(3)

      // Next full cycle reaches lastGroupIndex (2) and stops cleanly without further ticks
      vi.advanceTimersByTime(3000)
      expect(onAdvance).toHaveBeenCalledTimes(2)
      expect(currentGroupIndex.value).toBe(2)
      expect(auto.autoTurnRemaining.value).toBe(3)

      vi.advanceTimersByTime(5000)
      expect(onAdvance).toHaveBeenCalledTimes(2)

      // Disposing scope stops any active countdown and resets remaining
      currentGroupIndex.value = 0
      auto.startAutoTurnCountdown()
      vi.advanceTimersByTime(1000)
      expect(auto.autoTurnRemaining.value).toBe(2)
      scope.stop()
      expect(auto.autoTurnRemaining.value).toBe(3)
      vi.advanceTimersByTime(5000)
      expect(onAdvance).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
