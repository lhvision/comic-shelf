import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import GuestDeviceList from '@/components/curator/guest/GuestDeviceList.vue'
import GuestCard from '@/components/curator/guest/GuestCard.vue'
import GuestPassActions from '@/components/curator/guest/GuestPassActions.vue'
import GuestSuccessVoucher from '@/components/curator/guest/GuestSuccessVoucher.vue'
import GuestRosterTab from '@/components/curator/guest/GuestRosterTab.vue'
import GuestIssueTab from '@/components/curator/guest/GuestIssueTab.vue'
import GuestModal from '@/components/curator/GuestModal.vue'
import Modal from '@/components/Modal.vue'
import SegmentedTabs from '@/components/SegmentedTabs.vue'
import { useGuestPasses } from '@/composables/useGuestPasses'
import guestIssueTabSource from '@/components/curator/guest/GuestIssueTab.vue?raw'
import type { GuestPass } from '@/types'

const mockToast = vi.fn<(msg: string, type?: string) => void>()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ toast: mockToast }),
}))

const mockCopy = vi.fn<(text: string) => Promise<void>>()
vi.mock('@vueuse/core', async () => {
  const actual = await vi.importActual('@vueuse/core')
  return {
    ...actual,
    useClipboard: () => ({ copy: mockCopy }),
  }
})

describe('Guest Modal Components', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const samplePass: GuestPass = {
    id: 1,
    username: 'TestUser',
    token: 'token12345678901234567890',
    expires_at: 1800000000,
    is_active: true,
    is_expired: false,
    is_claimed: true,
    max_devices: 2,
    device_count: 1,
    devices: [
      {
        id: 101,
        pass_id: 1,
        device_token: 'devtoken1',
        device_name: 'Chrome on MacOS',
        user_agent: 'Chrome',
        last_ip: '192.168.1.5',
        created_at: 1700000000,
        last_active_at: 1700000000,
      },
    ],
    activation_status: 'active',
    created_at: 1700000000,
    updated_at: 1700000000,
  }

  describe('GuestDeviceList', () => {
    it('renders device chips correctly', () => {
      const wrapper = mount(GuestDeviceList, {
        props: {
          devices: samplePass.devices,
          passId: samplePass.id,
          operatingId: null,
        },
      })
      expect(wrapper.text()).toContain('Chrome on MacOS')
      expect(wrapper.text()).toContain('192.168.1.5')
    })

    it('handles kick confirmation interaction', async () => {
      const wrapper = mount(GuestDeviceList, {
        props: {
          devices: samplePass.devices,
          passId: samplePass.id,
          operatingId: null,
        },
      })
      const kickBtn = wrapper.find('.device-kick-btn')
      expect(kickBtn.classes()).toContain('btn-text')
      expect(kickBtn.classes()).not.toContain('btn-ghost')
      await kickBtn.trigger('click')
      expect(wrapper.text()).toContain('下线？')
      expect(wrapper.find('.device-kick-action.confirm-no').classes()).toContain('btn-ghost')

      const confirmBtn = wrapper.find('.device-kick-action.confirm-yes')
      await confirmBtn.trigger('click')
      expect(wrapper.emitted('removeDevice')).toBeTruthy()
      expect(wrapper.emitted('removeDevice')![0]).toEqual([1, 101])
    })
  })

  describe('GuestCard', () => {
    it('renders pass username and status seal', () => {
      const wrapper = mount(GuestCard, {
        props: {
          item: samplePass,
        },
      })
      expect(wrapper.find('.pass-name').text()).toBe('TestUser')
      expect(wrapper.find('.status-seal').text()).toContain('活跃 · 1/2台')
      expect(wrapper.find('.pass-link-btn').text()).toContain('复制专属直达链接')
    })

    it('uses pure danger AppButton styling for destructive confirmations without confirm-act override', async () => {
      const wrapper = mount(GuestCard, {
        props: {
          item: samplePass,
        },
      })

      const deleteTrigger = wrapper.findAll('button').find((b) => b.text().includes('注销'))
      expect(deleteTrigger).toBeDefined()
      expect(deleteTrigger!.classes()).toContain('btn-danger')
      await deleteTrigger!.trigger('click')

      const confirmBtn = wrapper.findAll('button').find((b) => b.text() === '删除')
      expect(confirmBtn).toBeDefined()
      expect(confirmBtn!.classes()).toContain('btn-danger')
      expect(confirmBtn!.classes()).not.toContain('confirm-act')
    })
  })

  describe('GuestPassActions', () => {
    it('copies direct link and token and switches to copied feedback state', async () => {
      mockCopy.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
      const wrapper = mount(GuestPassActions, {
        props: {
          pass: samplePass,
        },
      })

      const linkBtn = wrapper.find('.pass-link-btn')
      const tokenBtn = wrapper.find('.pass-token-btn')
      expect(tokenBtn.text()).toContain('token1••••567890')

      await linkBtn.trigger('click')
      await Promise.resolve()
      expect(mockCopy).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining(`token=${samplePass.token}`),
      )
      expect(linkBtn.text()).toContain('已复制专属直达链接')
      expect(linkBtn.classes()).toContain('btn-success')

      await tokenBtn.trigger('click')
      await Promise.resolve()
      expect(mockCopy).toHaveBeenNthCalledWith(2, samplePass.token)
      expect(tokenBtn.text()).toContain('已复制口令')
      expect(tokenBtn.classes()).toContain('btn-success')
    })
  })

  describe('GuestSuccessVoucher', () => {
    it('renders voucher details and triggers navigation emits', async () => {
      const wrapper = mount(GuestSuccessVoucher, {
        props: {
          pass: samplePass,
        },
      })
      expect(wrapper.text()).toContain('通行凭据已印发')
      expect(wrapper.text()).toContain('TestUser')
      expect(wrapper.find('.pass-link-btn').text()).toContain('复制专属免密直达链接')

      const navBtns = wrapper.findAllComponents('.voucher-nav-btn')
      expect(navBtns.length).toBe(2)
      await navBtns[0]!.trigger('click')
      expect(wrapper.emitted('issueNext')).toBeTruthy()
      await navBtns[1]!.trigger('click')
      expect(wrapper.emitted('viewRoster')).toBeTruthy()
    })
  })

  describe('GuestRosterTab', () => {
    it('renders and filters passes according to search query', async () => {
      const wrapper = mount(GuestRosterTab, {
        props: {
          passes: [
            samplePass,
            { ...samplePass, id: 2, username: 'OtherPerson' },
            { ...samplePass, id: 3, username: 'ThirdGuy' },
          ],
          loading: false,
          fetchError: null,
        },
      })
      expect(wrapper.findAllComponents(GuestCard).length).toBe(3)
      const refreshBtn = wrapper.find('.refresh-btn')
      expect(refreshBtn.classes()).toContain('btn-text')
      expect(refreshBtn.classes()).not.toContain('btn-ghost')

      const searchInput = wrapper.find('.roster-search-input')
      expect(searchInput.exists()).toBe(true)
      await searchInput.setValue('nonexistent')
      expect(wrapper.findAllComponents(GuestCard).length).toBe(0)
    })

    it('renders AppChip status filters with counts and filters passes on click', async () => {
      const wrapper = mount(GuestRosterTab, {
        props: {
          passes: [
            samplePass,
            { ...samplePass, id: 2, username: 'PendingGuest', activation_status: 'pending' },
            { ...samplePass, id: 3, username: 'ExpiredGuest', activation_status: 'expired' },
          ],
          loading: false,
          fetchError: null,
        },
      })

      const filterBar = wrapper.find('.filter-bar')
      expect(filterBar.attributes('role')).toBe('group')

      const chips = filterBar.findAll('.chip-button')
      expect(chips.length).toBe(5)
      expect(chips[0]?.attributes('aria-pressed')).toBe('true')
      expect(chips[0]?.find('.tag-count').text()).toBe('3')
      expect(chips[1]?.find('.tag-count').text()).toBe('1')
      expect(chips[3]?.find('.tag-count').text()).toBe('0')
      expect(chips[4]?.find('.tag-count').text()).toBe('1')

      await chips[4]?.trigger('click')
      expect(chips[4]?.attributes('aria-pressed')).toBe('true')
      expect(wrapper.findAllComponents(GuestCard).length).toBe(1)
      expect(wrapper.find('.pass-name').text()).toBe('ExpiredGuest')
    })
  })

  describe('GuestIssueTab', () => {
    it('renders form input and handles submit', async () => {
      const wrapper = mount(GuestIssueTab, {
        props: {
          justCreatedPass: null,
        },
      })
      const input = wrapper.find('#modal-guest-name-input')
      expect(input.exists()).toBe(true)
      expect(input.classes()).toContain('field-input')
      expect(input.classes()).toContain('issue-name-input')
      expect(input.classes()).not.toContain('field-input--lg')
      const issueNameInputBlock = guestIssueTabSource.match(
        /\.issue-name-input\s*\{([^}]*)\}/s,
      )?.[1]
      expect(issueNameInputBlock).toBeDefined()
      expect(issueNameInputBlock).toMatch(/min-height:\s*var\(--control-md\);/)
      expect(issueNameInputBlock).toMatch(/font-size:\s*var\(--text-md\);/)
      await input.setValue('NewVisitor')
      const submitBtn = wrapper.findComponent({ name: 'AppButton' })
      expect(submitBtn.exists()).toBe(true)
    })

    it('shares creating state from useGuestPasses and locks GuestModal close and tabs while busy', async () => {
      const { creating, modalVisible } = useGuestPasses()
      modalVisible.value = true
      creating.value = true
      try {
        const wrapper = mount(GuestModal, {
          global: {
            stubs: {
              Teleport: true,
              AmbientWatermark: true,
            },
          },
        })
        const modal = wrapper.findComponent(Modal)
        const tabs = wrapper.findComponent(SegmentedTabs)
        expect(modal.props()).toMatchObject({ preventClose: true })
        expect(tabs.props()).toMatchObject({ disabled: true })

        creating.value = false
        await nextTick()
        await nextTick()
        expect(wrapper.findComponent(Modal).props()).toMatchObject({ preventClose: false })
        expect(wrapper.findComponent(SegmentedTabs).props()).toMatchObject({ disabled: false })
        wrapper.unmount()
      } finally {
        creating.value = false
        modalVisible.value = false
      }
    })
  })
})
