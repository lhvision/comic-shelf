import { describe, it, expect, vi, beforeEach } from 'vite-plus/test'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import ReplacePagesModal from '@/components/detail/ReplacePagesModal.vue'
import AppendPagesModal from '@/components/detail/AppendPagesModal.vue'
import Modal from '@/components/Modal.vue'
import AppButton from '@/components/AppButton.vue'
import { api } from '@/api/client'
import type { ComicDetail, ComicMeta } from '@/types'

const mockToast = vi.fn<(msg: string, type?: string) => void>()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ toast: mockToast }),
}))

const mockBroadcastLocalChange = vi.fn<(...args: unknown[]) => void>()
vi.mock('@/composables/useSystemEvents', () => ({
  useSystemEvents: () => ({ broadcastLocalChange: mockBroadcastLocalChange }),
}))

vi.mock('@/api/client', () => ({
  api: {
    replaceComicPages: vi.fn<typeof api.replaceComicPages>(),
    replaceComicPagesFromPath: vi.fn<typeof api.replaceComicPagesFromPath>(),
    uploadPages: vi.fn<typeof api.uploadPages>(),
  },
}))

describe('ReplacePagesModal Component', () => {
  const baseMeta: ComicMeta = {
    source: 'local',
    source_id: 'test1234',
    display_id: 'LOC_test1234',
    title: '测试漫画',
    authors: ['作者'],
    works: [],
    actors: [],
    tags: [],
    description: '',
    uploader: null,
    page_count: 20,
    published_at: '2026-01-01',
    updated_at: '2026-01-01',
    views: '0',
    likes: '0',
    comment_count: 0,
    favorite: false,
    cover_count: 1,
    source_url: '',
    pages: [],
    imported_at: '2026-01-01',
    last_checked_at: '2026-01-01',
    raw: {},
    chapters: [
      { id: 'ch1', title: '第 1 话', index: 1, page_count: 10, start: 1 },
      { id: 'ch2', title: '第 2 话', index: 2, page_count: 10, start: 11 },
    ],
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  function createWrapper(propsData = {}) {
    return mount(ReplacePagesModal, {
      props: {
        open: true,
        meta: baseMeta,
        ...propsData,
      },
      global: {
        stubs: {
          Teleport: true,
          AppIcon: {
            template: '<span class="app-icon" :data-name="name" />',
            props: ['name'],
          },
          FileStagingDropZone: {
            template: '<div class="file-staging-stub" />',
            props: ['mode', 'files', 'serverPath', 'disabled'],
          },
        },
      },
    })
  }

  it('renders default state with preventClose=false and cancel button enabled', () => {
    const wrapper = createWrapper()
    const modal = wrapper.findComponent(Modal)
    expect(modal.exists()).toBe(true)
    const modalProps = modal.props() as Record<string, unknown>
    expect(modalProps.preventClose).toBe(false)

    const buttons = wrapper.findAllComponents(AppButton)
    const cancelBtn = buttons.find((b) => b.text().includes('取消'))
    const cancelProps = cancelBtn?.props() as Record<string, unknown> | undefined
    expect(cancelProps?.disabled).toBe(false)

    const submitBtn = buttons.find((b) => b.text().includes('确认重新装订'))
    expect(submitBtn?.exists()).toBe(true)
  })

  it('emits cancel when cancel button is clicked while not submitting', async () => {
    const wrapper = createWrapper()
    const buttons = wrapper.findAllComponents(AppButton)
    const cancelBtn = buttons.find((b) => b.text().includes('取消'))
    expect(cancelBtn).toBeDefined()

    await cancelBtn!.trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })

  it('locks modal with preventClose=true and disables cancel button while submitting', async () => {
    let resolveApi!: (value: ComicDetail) => void
    const pendingPromise = new Promise<ComicDetail>((resolve) => {
      resolveApi = resolve
    })
    vi.mocked(api.replaceComicPagesFromPath).mockReturnValue(pendingPromise)

    const wrapper = createWrapper()

    // Switch to path mode
    const vm = wrapper.vm as unknown as {
      mode: string
      serverPath: string
      ackReplace: boolean
    }
    vm.mode = 'path'
    vm.serverPath = '/valid/path'
    vm.ackReplace = true
    await nextTick()

    // Trigger submit
    const submitBtn = wrapper
      .findAllComponents(AppButton)
      .find((b) => b.text().includes('确认重新装订'))
    await submitBtn!.trigger('click')
    await nextTick()

    // Submitting state should now be active
    const modal = wrapper.findComponent(Modal)
    const modalProps = modal.props() as Record<string, unknown>
    expect(modalProps.preventClose).toBe(true)

    const buttons = wrapper.findAllComponents(AppButton)
    const cancelBtn = buttons.find((b) => b.text().includes('取消'))
    const cancelProps = cancelBtn?.props() as Record<string, unknown> | undefined
    expect(cancelProps?.disabled).toBe(true)

    const chapterTrigger = wrapper.find('#replace-select-chap')
    expect((chapterTrigger.element as HTMLButtonElement).disabled).toBe(true)

    // Submit button displays loading state and spinner
    const activeSubmitBtn = buttons.find((b) => {
      const p = b.props() as Record<string, unknown>
      return p.loading === true
    })
    expect(activeSubmitBtn?.exists()).toBe(true)
    expect(activeSubmitBtn?.find('.btn-spinner').exists()).toBe(true)
    expect(activeSubmitBtn?.text()).toContain('正在重新装订…')

    // Attempting to invoke cancel during submitting is safely blocked
    await cancelBtn!.trigger('click')
    expect(wrapper.emitted('cancel')).toBeUndefined()

    // Re-entrancy guard: Triggering submit again during submission is blocked
    await submitBtn!.trigger('click')
    expect(api.replaceComicPagesFromPath).toHaveBeenCalledTimes(1)

    // Resolve API call
    resolveApi({ meta: baseMeta } as ComicDetail)
    await flushPromises()

    const updatedModalProps = modal.props() as Record<string, unknown>
    expect(updatedModalProps.preventClose).toBe(false)
    expect((wrapper.find('#replace-select-chap').element as HTMLButtonElement).disabled).toBe(false)
    expect(wrapper.emitted('replaced')).toHaveLength(1)
  })

  it('selects chapter via AppDropdown inside Modal without triggering backdrop close and truncates long titles', async () => {
    const longTitle = '超长章节标题用于验证弹窗内块级下拉触发器截断不撑宽'.repeat(3)
    const wrapper = createWrapper({
      meta: {
        ...baseMeta,
        chapters: [
          { id: 'ch1', title: longTitle, index: 1, page_count: 10, start: 1 },
          { id: 'ch2', title: '第 2 话', index: 2, page_count: 15, start: 11 },
        ],
      },
    })

    const trigger = wrapper.find('#replace-select-chap')
    expect(trigger.exists()).toBe(true)
    expect(wrapper.find('.app-dropdown-root').classes()).toContain('is-block')
    expect(wrapper.find('.trigger-label').classes()).toContain('truncate')
    expect(trigger.attributes('title')).toBe(`第 1 话：${longTitle}`)

    await trigger.trigger('click')
    const items = wrapper.findAll('.dropdown-item')
    expect(items).toHaveLength(2)
    expect(items[1]!.text()).toContain('现有 15 页')

    await items[1]!.trigger('click')
    await nextTick()

    expect(wrapper.emitted('cancel')).toBeUndefined()
    expect(wrapper.find('.replace-alert').text()).toContain('第 2 话《第 2 话》（现有 15 页）')
  })

  it('associates chapter label via aria-labelledby instead of label[for] and handles Escape without closing modal', async () => {
    const wrapper = mount(ReplacePagesModal, {
      attachTo: document.body,
      props: {
        open: true,
        meta: baseMeta,
      },
      global: {
        stubs: {
          Teleport: true,
          AppIcon: {
            template: '<span class="app-icon" :data-name="name" />',
            props: ['name'],
          },
          FileStagingDropZone: {
            template: '<div class="file-staging-stub" />',
            props: ['mode', 'files', 'serverPath', 'disabled'],
          },
        },
      },
    })

    try {
      const label = wrapper.find('#replace-select-chap-label')
      const trigger = wrapper.find<HTMLButtonElement>('#replace-select-chap')
      const valueId = wrapper.find('#replace-select-chap .trigger-label').attributes('id')

      expect(label.exists()).toBe(true)
      expect(label.element.tagName.toLowerCase()).toBe('span')
      expect(label.attributes('for')).toBeUndefined()
      expect(trigger.attributes('aria-labelledby')).toBe(`replace-select-chap-label ${valueId}`)
      expect(trigger.attributes('command')).toBe('toggle-popover')
      expect(trigger.attributes('commandfor')).toBeTruthy()

      // 点击章节下拉并展开；焦点停留在 .modal-close 时按 Escape 只关闭下拉并归还焦点至触发器
      await trigger.trigger('click')
      expect(trigger.attributes('aria-expanded')).toBe('true')

      const closeBtn = wrapper.find<HTMLButtonElement>('.modal-close')
      closeBtn.element.focus()
      const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      closeBtn.element.dispatchEvent(esc)
      await nextTick()

      expect(trigger.attributes('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(trigger.element)
      expect(wrapper.emitted('cancel')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it('uses aria-labelledby without label[for] on AppendPagesModal chapter dropdown while keeping #select-chap anchor', async () => {
    const wrapper = mount(AppendPagesModal, {
      attachTo: document.body,
      props: {
        open: true,
        meta: baseMeta,
      },
      global: {
        stubs: {
          Teleport: true,
          AppIcon: {
            template: '<span class="app-icon" :data-name="name" />',
            props: ['name'],
          },
          FileStagingDropZone: {
            template: '<div class="file-staging-stub" />',
            props: ['mode', 'files', 'serverPath', 'disabled'],
          },
        },
      },
    })

    try {
      const label = wrapper.find('#select-chap-label')
      const trigger = wrapper.find<HTMLButtonElement>('#select-chap')
      const valueId = wrapper.find('#select-chap .trigger-label').attributes('id')

      expect(label.exists()).toBe(true)
      expect(label.element.tagName.toLowerCase()).toBe('span')
      expect(label.attributes('for')).toBeUndefined()
      expect(trigger.attributes('aria-labelledby')).toBe(`select-chap-label ${valueId}`)
      expect(trigger.attributes('command')).toBe('toggle-popover')
      expect(trigger.attributes('commandfor')).toBeTruthy()

      await trigger.trigger('click')
      expect(trigger.attributes('aria-expanded')).toBe('true')

      const closeBtn = wrapper.find<HTMLButtonElement>('.modal-close')
      closeBtn.element.focus()
      const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      closeBtn.element.dispatchEvent(esc)
      await nextTick()

      expect(trigger.attributes('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(trigger.element)
      expect(wrapper.emitted('cancel')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it('does not toast, broadcast, or emit appended when AppendPagesModal unmounts mid-upload', async () => {
    let capturedSignal: AbortSignal | undefined
    vi.mocked(api.uploadPages).mockImplementationOnce(
      (_src, _id, _chunk, _chap, _title, options) => {
        capturedSignal = options?.signal
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          )
        })
      },
    )

    const wrapper = mount(AppendPagesModal, {
      attachTo: document.body,
      props: {
        open: true,
        meta: baseMeta,
      },
      global: {
        stubs: {
          Teleport: true,
          AppIcon: {
            template: '<span class="app-icon" :data-name="name" />',
            props: ['name'],
          },
        },
      },
    })

    const dropZone = wrapper.findComponent({ name: 'FileStagingDropZone' })
    const file = new File(['img'], '001.jpg', { type: 'image/jpeg' })
    dropZone.vm.$emit('update:files', [file])
    await nextTick()

    const submitBtn = wrapper
      .findAllComponents(AppButton)
      .find((btn) => btn.text().includes('确认追加'))
    expect(submitBtn).toBeDefined()
    await submitBtn!.trigger('click')
    await nextTick()

    expect(capturedSignal?.aborted).toBe(false)

    // Unmounting mid-upload must abort without firing false success toast, broadcast, or emit
    wrapper.unmount()
    await flushPromises()

    expect(capturedSignal?.aborted).toBe(true)
    expect(mockToast).not.toHaveBeenCalled()
    expect(mockBroadcastLocalChange).not.toHaveBeenCalled()
    expect(wrapper.emitted('appended')).toBeUndefined()
  })
})
