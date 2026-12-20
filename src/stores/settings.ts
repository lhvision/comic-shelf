import { ref } from 'vue'
import { defineStore } from 'pinia'
import { useLocalStorage } from '@vueuse/core'
import { api } from '@/api/client'
import { clamp } from '@/utils/math'

const STORAGE_KEY = 'comic-shelf:download-concurrency:v1'
const DEFAULT_DOWNLOAD_CONCURRENCY = 3
const MIN = 1
const MAX = 16

/** 下载并发设置：localStorage 记忆，后端 env(COMIC_SHELF_MAX_CONCURRENT_DOWNLOADS) 锁定优先。 */
export const useAppSettings = defineStore('appSettings', () => {
  const savedConcurrency = useLocalStorage<number>(STORAGE_KEY, DEFAULT_DOWNLOAD_CONCURRENCY)
  const concurrency = ref(savedConcurrency.value || DEFAULT_DOWNLOAD_CONCURRENCY)
  const envControlled = ref(false)
  const loading = ref(false)
  const updating = ref(false)
  const guestHideNewComics = ref(false)

  async function loadConcurrency() {
    try {
      const info = await api.downloadConcurrency()
      concurrency.value = info.limit
      envControlled.value = info.env_controlled

      // 后端重启过但前端 localStorage 还记得选择 → 把选择推回后端（env 未锁定时）。
      const saved = savedConcurrency.value
      if (
        !envControlled.value &&
        Number.isFinite(saved) &&
        saved >= MIN &&
        saved <= MAX &&
        saved !== info.limit
      ) {
        await set(saved)
      }
    } catch {
      /* 后端不支持时保留默认值 */
    }
  }

  async function load() {
    loading.value = true
    try {
      await Promise.all([loadConcurrency(), loadGuestPrivacy()])
    } finally {
      loading.value = false
    }
  }

  async function loadGuestPrivacy() {
    try {
      const info = await api.guestPrivacy()
      guestHideNewComics.value = info.guest_hide_new_comics
    } catch {
      /* ignore */
    }
  }

  async function setGuestHideNewComics(value: boolean) {
    const prev = guestHideNewComics.value
    guestHideNewComics.value = value
    try {
      const info = await api.setGuestPrivacy(value)
      guestHideNewComics.value = info.guest_hide_new_comics
      return true
    } catch {
      guestHideNewComics.value = prev
      return false
    }
  }

  async function set(value: number) {
    if (envControlled.value || updating.value || !Number.isFinite(value)) return false
    const prevConcurrency = concurrency.value
    const prevSavedConcurrency = savedConcurrency.value
    const next = clamp(Math.round(value), MIN, MAX)
    updating.value = true
    concurrency.value = next
    savedConcurrency.value = next
    try {
      const info = await api.setDownloadConcurrency(next)
      concurrency.value = info.limit
      envControlled.value = info.env_controlled
      return true
    } catch {
      // 失败回滚乐观值，避免界面与 localStorage 残留未生效配置
      concurrency.value = prevConcurrency
      savedConcurrency.value = prevSavedConcurrency
      return false
    } finally {
      updating.value = false
    }
  }

  async function inc() {
    if (!envControlled.value) await set(concurrency.value + 1)
  }

  async function dec() {
    if (!envControlled.value) await set(concurrency.value - 1)
  }

  return {
    concurrency,
    envControlled,
    guestHideNewComics,
    loading,
    updating,
    min: MIN,
    max: MAX,
    load,
    loadGuestPrivacy,
    setGuestHideNewComics,
    set,
    inc,
    dec,
  }
})
