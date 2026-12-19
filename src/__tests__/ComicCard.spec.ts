import { describe, it, expect, vi } from 'vite-plus/test'
import { mount } from '@vue/test-utils'
import { api } from '@/api/client'
import ComicCard from '@/components/ComicCard.vue'
import type { LibrarySummary } from '@/types'

function createSampleComic(overrides: Partial<LibrarySummary> = {}): LibrarySummary {
  return {
    source: 'local',
    source_id: '20260918_010452',
    display_id: 'LOC_20260918_010452',
    title: '测试漫画',
    cover_paths: ['/cover1.webp', '/cover2.webp', '/cover3.webp', '/cover4.webp'],
    page_count: 20,
    cached_pages: 20,
    favorite: false,
    authors: ['作者'],
    works: [],
    actors: [],
    tags: ['百合', '纯爱'],
    views: '',
    likes: '',
    uploaded_at: '2026-09-18T00:00:00Z',
    published_at: '2026-09-18T00:00:00Z',
    updated_at: '2026-09-18T00:00:00Z',
    imported_at: '2026-09-18T00:00:00Z',
    cover_count: 4,
    ...overrides,
  }
}

describe('ComicCard component', () => {
  it('renders views and card-progress when views are present', () => {
    const comic = createSampleComic({
      source: 'jm',
      source_id: '1059521',
      display_id: 'JM1059521',
      views: '13K',
    })

    const wrapper = mount(ComicCard, {
      props: { comic },
      global: {
        stubs: {
          RouterLink: {
            template: '<a><slot /></a>',
          },
          AppTextClamp: true,
          FavoriteButton: true,
        },
      },
    })

    const foot = wrapper.find('.card-foot')
    expect(foot.exists()).toBe(true)

    const views = wrapper.find('.views')
    expect(views.exists()).toBe(true)
    expect(views.text()).toBe('13K 次观看')

    const progress = wrapper.find('.card-progress')
    expect(progress.exists()).toBe(true)
  })

  it('omits views and keeps card-progress pinned when views are absent', () => {
    const comic = createSampleComic({
      source: 'local',
      source_id: '20260918_010452',
      display_id: 'LOC_20260918_010452',
      views: '',
    })

    const wrapper = mount(ComicCard, {
      props: { comic },
      global: {
        stubs: {
          RouterLink: {
            template: '<a><slot /></a>',
          },
          AppTextClamp: true,
          FavoriteButton: true,
        },
      },
    })

    const foot = wrapper.find('.card-foot')
    expect(foot.exists()).toBe(true)

    const views = wrapper.find('.views')
    expect(views.exists()).toBe(false)

    const progress = wrapper.find('.card-progress')
    expect(progress.exists()).toBe(true)
  })

  it('displays clean display_id stamp on cover with title attribute', () => {
    const comic = createSampleComic({
      display_id: 'LOC_20260918_010452',
    })

    const wrapper = mount(ComicCard, {
      props: { comic },
      global: {
        stubs: {
          RouterLink: {
            template: '<a><slot /></a>',
          },
          AppTextClamp: true,
          FavoriteButton: true,
        },
      },
    })

    const stamp = wrapper.find('.id-stamp')
    expect(stamp.exists()).toBe(true)
    expect(stamp.text()).toBe('LOC_20260918_010452')
    expect(stamp.attributes('title')).toBe('LOC_20260918_010452')
  })

  it('coexists with reading stamp without interference when comic is in-progress', () => {
    const comic = createSampleComic({
      display_id: 'COPY_xiangyaochengweiyingzhishilizhe',
      last_page: 5,
      page_count: 2846,
    })

    const wrapper = mount(ComicCard, {
      props: { comic },
      global: {
        stubs: {
          RouterLink: {
            template: '<a><slot /></a>',
          },
          AppTextClamp: true,
          FavoriteButton: true,
        },
      },
    })

    const idStamp = wrapper.find('.id-stamp')
    expect(idStamp.exists()).toBe(true)
    expect(idStamp.text()).toBe('COPY_xiangyaochengweiyingzhishilizhe')
    expect(idStamp.attributes('title')).toBe('COPY_xiangyaochengweiyingzhishilizhe')

    const readingStamp = wrapper.find('.reading-stamp.is-reading')
    expect(readingStamp.exists()).toBe(true)
    expect(readingStamp.text()).toBe('5P / 2846P')
  })

  it('keeps match-stamp click isolated from outer card-link navigation', async () => {
    const comic = createSampleComic({
      source: 'jm',
      source_id: '998877',
      display_id: 'JM998877',
    })

    const wrapper = mount(ComicCard, {
      props: {
        comic,
        searchMatch: { bestMatchPage: 12, bestScore: 0.92 },
      },
      global: {
        stubs: {
          RouterLink: {
            props: ['to'],
            template:
              "<a :href=\"typeof to === 'string' ? to : to.name === 'comic-detail' ? `/comic/${to.params.source}/${to.params.sourceId}` : `/comic/${to.params.source}/${to.params.sourceId}/read/${to.params.page}`\"><slot /></a>",
          },
          AppTextClamp: true,
          FavoriteButton: true,
        },
      },
    })

    const outerLink = wrapper.find('a.card-link')
    const matchStamp = wrapper.find('a.match-stamp')
    expect(outerLink.exists()).toBe(true)
    expect(matchStamp.exists()).toBe(true)
    expect(matchStamp.attributes('href')).toBe('/comic/jm/998877/read/12')
    expect(outerLink.element.contains(matchStamp.element)).toBe(true)

    let outerClicked = false
    outerLink.element.addEventListener('click', () => {
      outerClicked = true
    })
    await matchStamp.trigger('click')
    expect(outerClicked).toBe(false)
  })

  it('mounts FavoriteButton inside cover-front-stage as a sibling of cover-front so it tilts in 3D lockstep without being clipped', () => {
    const comic = createSampleComic({ favorite: true })
    const wrapper = mount(ComicCard, {
      props: { comic },
      global: {
        stubs: {
          RouterLink: { template: '<a><slot /></a>' },
          AppTextClamp: true,
          FavoriteButton: true,
        },
      },
    })

    const stage = wrapper.find('.cover-front-stage')
    const coverFront = wrapper.find('.cover-front')
    const fav = wrapper.find('.cover-favorite')
    expect(stage.exists()).toBe(true)
    expect(coverFront.exists()).toBe(true)
    expect(fav.exists()).toBe(true)
    expect(stage.element.contains(fav.element)).toBe(true)
    expect(coverFront.element.contains(fav.element)).toBe(false)
  })

  it('does not prefetch comic detail or mount deck images on FavoriteButton touch/focus, while card touch still prefetches', async () => {
    vi.useFakeTimers()
    const detailSpy = vi.spyOn(api, 'detail').mockResolvedValue(undefined as never)
    try {
      const comic = createSampleComic({ source: 'jm', source_id: '765434' })
      const wrapper = mount(ComicCard, {
        props: { comic },
        global: {
          stubs: {
            RouterLink: { template: '<a><slot /></a>' },
            AppTextClamp: true,
            FavoriteButton: {
              template:
                '<button class="favorite-button" type="button"><svg class="fav-icon" /></button>',
            },
          },
        },
      })

      const card = wrapper.find('.comic-card')
      const fav = wrapper.find('.cover-favorite')
      const favIcon = wrapper.find('.fav-icon')
      // 模拟真实触屏事件序：先向宿主派发非冒泡的 pointerenter(touch)，再由按钮内部 SVG 子节点冒泡 pointerdown(touch)
      await card.trigger('pointerenter', { pointerType: 'touch' })
      await favIcon.trigger('pointerdown', { pointerType: 'touch' })
      await fav.trigger('focusin')
      vi.advanceTimersByTime(150)

      expect(detailSpy).not.toHaveBeenCalled()
      expect(wrapper.findAll('.deck-leaf-img').length).toBe(0)

      // 触屏按在卡片主体上仍可正常触发低优先级详情预取且不挂载叠牌 DOM
      await wrapper.find('.card-link').trigger('pointerdown', { pointerType: 'touch' })
      expect(detailSpy).toHaveBeenCalledExactlyOnceWith('jm', '765434', { priority: 'low' })
      expect(wrapper.findAll('.deck-leaf-img').length).toBe(0)
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
      detailSpy.mockRestore()
    }
  })

  it('renders 已读 stamp for completed comic and hides it when hideCompletedStamp is true', () => {
    const comic = createSampleComic({
      last_page: 20,
      page_count: 20,
      read_total_pages: 20,
    })

    const visibleWrapper = mount(ComicCard, {
      props: { comic },
      global: {
        stubs: {
          RouterLink: { template: '<a><slot /></a>' },
          AppTextClamp: true,
          FavoriteButton: true,
        },
      },
    })

    const completedStamp = visibleWrapper.find('.reading-stamp.is-completed')
    expect(completedStamp.exists()).toBe(true)
    expect(completedStamp.text()).toBe('已读')

    const archivedWrapper = mount(ComicCard, {
      props: { comic, hideCompletedStamp: true },
      global: {
        stubs: {
          RouterLink: { template: '<a><slot /></a>' },
          AppTextClamp: true,
          FavoriteButton: true,
        },
      },
    })

    expect(archivedWrapper.find('.reading-stamp.is-completed').exists()).toBe(false)
  })

  it('does not mount deck-leaf images on touchstart (prevents mobile double-tap) but mounts on mouse pointerenter', async () => {
    const comic = createSampleComic()
    const wrapper = mount(ComicCard, {
      props: { comic },
      global: {
        stubs: {
          RouterLink: { template: '<a><slot /></a>' },
          AppTextClamp: true,
          FavoriteButton: true,
        },
      },
    })

    expect(wrapper.findAll('.deck-leaf-img').length).toBe(0)

    await wrapper.find('.comic-card').trigger('touchstart')
    expect(wrapper.findAll('.deck-leaf-img').length).toBe(0)

    await wrapper.find('.comic-card').trigger('pointerenter', { pointerType: 'touch' })
    expect(wrapper.findAll('.deck-leaf-img').length).toBe(0)

    await wrapper.find('.comic-card').trigger('pointerenter', { pointerType: 'mouse' })
    expect(wrapper.findAll('.deck-leaf-img').length).toBe(3)
  })

  it('passes priority: low when hover-prefetching comic detail', async () => {
    vi.useFakeTimers()
    const detailSpy = vi.spyOn(api, 'detail').mockResolvedValue(undefined as never)
    try {
      const comic = createSampleComic({ source: 'jm', source_id: '765432' })
      const wrapper = mount(ComicCard, {
        props: { comic },
        global: {
          stubs: {
            RouterLink: { template: '<a><slot /></a>' },
            AppTextClamp: true,
            FavoriteButton: true,
          },
        },
      })

      await wrapper.find('.comic-card').trigger('pointerenter', { pointerType: 'mouse' })
      vi.advanceTimersByTime(100)

      expect(detailSpy).toHaveBeenCalledExactlyOnceWith('jm', '765432', { priority: 'low' })
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
      detailSpy.mockRestore()
    }
  })

  it('cancels hover prefetch on pointerleave and on component unmount before 90ms', async () => {
    vi.useFakeTimers()
    const detailSpy = vi.spyOn(api, 'detail').mockResolvedValue(undefined as never)
    try {
      const comic = createSampleComic({ source: 'jm', source_id: '765433' })
      const wrapper = mount(ComicCard, {
        props: { comic },
        global: {
          stubs: {
            RouterLink: { template: '<a><slot /></a>' },
            AppTextClamp: true,
            FavoriteButton: true,
          },
        },
      })

      // pointerleave before 90ms cancels scheduled prefetch
      await wrapper.find('.comic-card').trigger('pointerenter', { pointerType: 'mouse' })
      vi.advanceTimersByTime(50)
      await wrapper.find('.comic-card').trigger('pointerleave')
      vi.advanceTimersByTime(100)
      expect(detailSpy).not.toHaveBeenCalled()

      // unmount before 90ms auto-cancels via useTimeoutFn scope cleanup
      await wrapper.find('.comic-card').trigger('pointerenter', { pointerType: 'mouse' })
      vi.advanceTimersByTime(50)
      wrapper.unmount()
      vi.advanceTimersByTime(100)
      expect(detailSpy).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      detailSpy.mockRestore()
    }
  })
})
