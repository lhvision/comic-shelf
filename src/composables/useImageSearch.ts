import { ref, shallowRef } from 'vue'
import { createGlobalState, tryOnMounted, tryOnScopeDispose } from '@vueuse/core'
import { api, onAuthSuccess, onSessionReset } from '@/api/client'
import { useAuth } from '@/composables/useAuth'
import { scheduleBackgroundTask } from '@/composables/useIdlePrefetch'
import type { ImageSearchResultItem } from '@/types'

const MAX_AUTO_RETRIES = 3
const RETRY_INTERVAL_MS = 6000

export const useImageSearch = createGlobalState(() => {
  const { isDirectPass, authRequired, authenticated } = useAuth()
  const isAvailable = ref(false)
  const isChecking = ref(false)
  const isSearching = ref(false)
  const error = ref('')
  const searchImageFile = shallowRef<File | null>(null)
  const searchImagePreviewUrl = ref('')
  const searchResults = shallowRef<ImageSearchResultItem[] | null>(null)
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let cancelInitialProbe: (() => void) | null = null
  let statusAbortController: AbortController | null = null
  let searchAbortController: AbortController | null = null
  let autoRetryCount = 0
  let inFlightCheck: Promise<boolean> | null = null
  let isDisposed = false
  let isManualRequested = false
  let stateEpoch = 0

  const clearRetryTimer = () => {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (cancelInitialProbe) {
      cancelInitialProbe()
      cancelInitialProbe = null
    }
  }

  const scheduleRetry = () => {
    if (isDisposed || isManualRequested) return
    autoRetryCount++
    if (autoRetryCount < MAX_AUTO_RETRIES && typeof window !== 'undefined') {
      clearRetryTimer()
      retryTimer = setTimeout(() => {
        void checkStatus()
      }, RETRY_INTERVAL_MS)
    }
  }

  const checkStatus = async (manual = false): Promise<boolean> => {
    if (manual) {
      isManualRequested = true
      clearRetryTimer()
    }
    if (inFlightCheck) return inFlightCheck

    const epoch = stateEpoch
    const controller = new AbortController()
    statusAbortController = controller
    isChecking.value = true
    inFlightCheck = (async () => {
      try {
        const data = await api.imageSearchStatus({ signal: controller.signal })
        if (controller.signal.aborted || epoch !== stateEpoch) return false
        isAvailable.value = Boolean(data.available)
        if (isAvailable.value) {
          autoRetryCount = 0
          clearRetryTimer()
        } else {
          scheduleRetry()
        }
        return isAvailable.value
      } catch {
        if (controller.signal.aborted || epoch !== stateEpoch) return false
        isAvailable.value = false
        scheduleRetry()
        return false
      } finally {
        if (statusAbortController === controller) {
          statusAbortController = null
        }
        if (epoch === stateEpoch) {
          isChecking.value = false
          inFlightCheck = null
        }
      }
    })()
    return inFlightCheck
  }

  const scheduleProbe = () => {
    if (isDisposed || isManualRequested || isAvailable.value) return
    if (isDirectPass.value || (authRequired.value && !authenticated.value)) return
    clearRetryTimer()
    // 识图服务探测延后至首屏之后低优先级执行，不与首屏 /api/library 竞争连接池
    cancelInitialProbe = scheduleBackgroundTask(
      () => {
        cancelInitialProbe = null
        if (
          !isDisposed &&
          !isManualRequested &&
          !isAvailable.value &&
          !isDirectPass.value &&
          !(authRequired.value && !authenticated.value)
        ) {
          void checkStatus()
        }
      },
      { delay: 800, timeout: 2500 },
    )
  }

  tryOnMounted(scheduleProbe)

  const clearImage = () => {
    if (searchAbortController) {
      searchAbortController.abort()
      searchAbortController = null
    }
    isSearching.value = false
    if (searchImagePreviewUrl.value) {
      URL.revokeObjectURL(searchImagePreviewUrl.value)
    }
    searchImagePreviewUrl.value = ''
    searchImageFile.value = null
    searchResults.value = null
    error.value = ''
  }

  tryOnScopeDispose(() => {
    isDisposed = true
    if (statusAbortController) {
      statusAbortController.abort()
      statusAbortController = null
    }
    if (searchAbortController) {
      searchAbortController.abort()
      searchAbortController = null
    }
    clearRetryTimer()
    clearImage()
  })

  const searchWithFile = async (file: File) => {
    clearImage()
    const controller = new AbortController()
    searchAbortController = controller

    searchImageFile.value = file
    searchImagePreviewUrl.value = URL.createObjectURL(file)
    isSearching.value = true
    error.value = ''

    try {
      const results = await api.imageSearch(file, { signal: controller.signal })
      if (searchAbortController === controller) {
        searchResults.value = results
      }
    } catch (e: unknown) {
      if (controller.signal.aborted) return
      error.value = e instanceof Error ? e.message : '以图搜图请求失败'
      searchResults.value = null
    } finally {
      if (searchAbortController === controller) {
        isSearching.value = false
        searchAbortController = null
      }
    }
  }

  const handlePaste = (event: ClipboardEvent) => {
    if (!isAvailable.value) return
    const items = event.clipboardData?.items
    if (!items) return

    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile()
        if (file) {
          event.preventDefault()
          void searchWithFile(file)
          return
        }
      }
    }
  }

  const handleDrop = (event: DragEvent) => {
    if (!isAvailable.value) return
    const files = event.dataTransfer?.files
    if (!files) return

    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      if (file && file.type.startsWith('image/')) {
        event.preventDefault()
        void searchWithFile(file)
        return
      }
    }
  }

  const resetState = () => {
    stateEpoch++
    clearRetryTimer()
    if (statusAbortController) {
      statusAbortController.abort()
      statusAbortController = null
    }
    if (searchAbortController) {
      searchAbortController.abort()
      searchAbortController = null
    }
    clearImage()
    isAvailable.value = false
    isChecking.value = false
    isSearching.value = false
    autoRetryCount = 0
    inFlightCheck = null
    isDisposed = false
    isManualRequested = false
  }

  onSessionReset(resetState)
  // 登出/401/身份切换触发 resetState 后，新会话认证就绪且非单本沙箱时重新安排状态探测
  onAuthSuccess(() => {
    if (!isDirectPass.value) {
      scheduleProbe()
    }
  })

  return {
    isAvailable,
    isChecking,
    isSearching,
    error,
    searchImageFile,
    searchImagePreviewUrl,
    searchResults,
    searchWithFile,
    clearImage,
    checkStatus,
    handlePaste,
    handleDrop,
    resetState,
  }
})
