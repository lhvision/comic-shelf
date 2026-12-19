import { describe, it, expect, beforeEach, vi } from 'vite-plus/test'
import { flushPromises, mount } from '@vue/test-utils'
import { createTestPinia } from './testUtils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { api, DEFAULT_PROVIDERS } from '@/api/client'
import { useAuth } from '@/composables/useAuth'
import App from '../App.vue'

describe('App', () => {
  beforeEach(() => {
    const { authRequired, authenticated, role, userId, checking } = useAuth()
    authRequired.value = false
    authenticated.value = true
    role.value = 'admin'
    userId.value = ''
    checking.value = false
    vi.restoreAllMocks()
  })

  it('mounts the Paper Room app frame', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: { template: '<div />' } }],
    })

    await router.push('/')
    await router.isReady()

    const wrapper = mount(App, {
      global: {
        plugins: [createTestPinia(), router],
      },
    })

    expect(wrapper.find('.app-frame').exists()).toBe(true)
    expect(wrapper.find('main.app-main').exists()).toBe(true)
    wrapper.unmount()
  })

  it('defers AppHeader mounting while cold-start route.name is undefined and stays unmounted on reader', async () => {
    vi.spyOn(api, 'authStatus').mockResolvedValue({
      auth_required: false,
      authenticated: true,
      can_write: true,
      role: 'admin',
      user_id: 'curator',
    })
    const providersSpy = vi.spyOn(api, 'providers').mockResolvedValue(DEFAULT_PROVIDERS)

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'library', component: { template: '<div />' } },
        {
          path: '/comic/:source/:sourceId/read/:page?',
          name: 'reader',
          component: { template: '<div />' },
        },
      ],
    })

    // Cold-start before router.push / router.isReady(): route.name is undefined
    const wrapper = mount(App, {
      global: {
        plugins: [createTestPinia(), router],
      },
    })

    expect(router.currentRoute.value.name).toBeUndefined()
    expect(wrapper.find('header.site-header').exists()).toBe(false)
    expect(providersSpy).not.toHaveBeenCalled()

    // Resolving directly into reader keeps AppHeader unmounted
    await router.push('/comic/jm/123/read/1')
    await router.isReady()
    await flushPromises()
    expect(wrapper.find('header.site-header').exists()).toBe(false)
    expect(providersSpy).not.toHaveBeenCalled()

    // Leaving reader to library mounts AppHeader and fetches providers
    await router.push('/')
    await flushPromises()
    expect(wrapper.find('header.site-header').exists()).toBe(true)
    expect(providersSpy).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })
})
