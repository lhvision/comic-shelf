/**
 * @file useReaderPip.ts
 * @description 桌面悬浮阅览窗（Document Picture-in-Picture API）生命周期与样式迁移组合式函数。
 *
 * 遵循 docs/JS_RADAR.md §3.10 与渐进增强契约：
 * - 仅在 Secure Context + 支持 `window.documentPictureInPicture` 的桌面端激活，其余环境静默隐藏；
 * - 一次性通过 `DocumentFragment` 同步迁移主文档 `document.styleSheets`（外链 `<link>` 校验 `http:`/`https:`/`blob:` 协议并保留 `media`/`crossorigin`/`integrity`/`referrerpolicy`，内联 `<style>` 无损复制 `textContent`），保证暗室 Token 与 Scoped CSS 首开即生效；
 * - 监听小窗 `pagehide` 与组件作用域销毁（`tryOnScopeDispose`），防止路由离开后残留孤儿小窗。
 */

import { computed, ref, watch, type Ref } from 'vue'
import { tryOnScopeDispose, useMediaQuery } from '@vueuse/core'

export interface UseReaderPipOptions {
  /** 外部受控的悬浮窗打开状态 Ref */
  open?: Ref<boolean>
  /** 当前作品标题（响应式，切换作品时同步更新悬浮窗标题栏） */
  title?: Ref<string | undefined>
  /** 当前画页是否处于放大态 */
  isZoomed?: Ref<boolean>
  /** 放大态复位回调（开启小窗前退出放大，避免双端状态混淆） */
  onResetZoom?: () => void
  /** 小窗成功打开后的回调 */
  onOpen?: () => void
  /** 小窗关闭并还原主窗后的回调 */
  onClose?: () => void
}

const ALLOWED_STYLESHEET_PROTOCOLS = new Set(['http:', 'https:', 'blob:'])

const PIP_BASE_STYLE_CSS = `
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100dvh;
    overflow: hidden;
    background: var(--reader-bg);
    color: var(--reader-ink);
    font-family: var(--font-body, system-ui, sans-serif);
  }
`

function formatPipTitle(title?: string): string {
  return title ? `${title} · 悬浮阅览` : '纸间 · 悬浮阅览窗'
}

function isAllowedStylesheetHref(href: string): boolean {
  if (!href) return false
  const parsed = URL.parse(href, document.baseURI)
  return parsed !== null && ALLOWED_STYLESHEET_PROTOCOLS.has(parsed.protocol)
}

function copyOptionalAttribute(source: Element, target: Element, name: string): void {
  const value = source.getAttribute(name)
  if (value !== null) {
    target.setAttribute(name, value)
  }
}

function serializeStyleSheetRules(styleSheet: CSSStyleSheet): string {
  try {
    const rules = styleSheet.cssRules
    if (rules.length === 0) return ''
    const parts: string[] = []
    for (let i = 0; i < rules.length; i++) {
      parts.push(rules[i]!.cssText)
    }
    return parts.join('\n')
  } catch {
    // 忽略受跨域策略限制或尚未就绪的样式表
    return ''
  }
}

function copyStylesToPipWindow(pipWindow: Window): void {
  const targetDoc = pipWindow.document
  const targetHead = targetDoc.head
  if (!targetHead) return

  const fragment = targetDoc.createDocumentFragment()

  for (const styleSheet of Array.from(document.styleSheets)) {
    if (styleSheet.disabled) continue
    const owner = styleSheet.ownerNode

    if (styleSheet.href) {
      if (!isAllowedStylesheetHref(styleSheet.href)) continue
      const link = targetDoc.createElement('link')
      link.rel = 'stylesheet'
      link.href = styleSheet.href
      if (owner instanceof HTMLLinkElement) {
        copyOptionalAttribute(owner, link, 'media')
        copyOptionalAttribute(owner, link, 'crossorigin')
        copyOptionalAttribute(owner, link, 'integrity')
        copyOptionalAttribute(owner, link, 'referrerpolicy')
      } else if (styleSheet.media.mediaText) {
        link.media = styleSheet.media.mediaText
      }
      fragment.appendChild(link)
      continue
    }

    const cssText =
      owner instanceof HTMLStyleElement && (owner.textContent ?? '').trim().length > 0
        ? owner.textContent!
        : serializeStyleSheetRules(styleSheet)
    if (!cssText) continue

    const style = targetDoc.createElement('style')
    if (styleSheet.media.mediaText) {
      style.media = styleSheet.media.mediaText
    }
    style.textContent = cssText
    fragment.appendChild(style)
  }

  const baseStyle = targetDoc.createElement('style')
  baseStyle.textContent = PIP_BASE_STYLE_CSS
  fragment.appendChild(baseStyle)
  targetHead.appendChild(fragment)
}

/**
 * 桌面悬浮阅览窗组合式函数
 * @param options 生命周期与联动选项
 */
export function useReaderPip(options: UseReaderPipOptions = {}) {
  const { open, title, isZoomed, onResetZoom, onOpen, onClose } = options

  const isCoarsePointer = useMediaQuery('(pointer: coarse)')
  const isPipSupported = computed(
    () =>
      typeof window !== 'undefined' &&
      Boolean(window.isSecureContext) &&
      'documentPictureInPicture' in window &&
      typeof window.documentPictureInPicture?.requestWindow === 'function' &&
      !isCoarsePointer.value,
  )

  const isPipOpen = open ?? ref(false)
  const pipMountTarget = ref<HTMLElement | null>(null)
  let pipWindowRef: Window | null = null
  let openingPromise: Promise<boolean> | null = null
  let isDisposed = false

  function cleanupPipState(triggerCloseCallback: boolean): void {
    const wasOpen = isPipOpen.value || pipMountTarget.value !== null || pipWindowRef !== null
    isPipOpen.value = false
    pipMountTarget.value = null
    pipWindowRef = null
    if (wasOpen && triggerCloseCallback) {
      onClose?.()
    }
  }

  function handlePipPageHide(): void {
    cleanupPipState(true)
  }

  function teardownPipWindow(triggerCloseCallback: boolean): void {
    const win = pipWindowRef
    if (win) {
      win.removeEventListener('pagehide', handlePipPageHide)
    }
    cleanupPipState(triggerCloseCallback)
    if (win && !win.closed) {
      try {
        win.close()
      } catch {
        // ignore close failure
      }
    }
  }

  async function openPip(overrideTitle?: string): Promise<boolean> {
    if (isDisposed || !isPipSupported.value) return false

    if (pipWindowRef && !pipWindowRef.closed) {
      pipWindowRef.focus()
      return true
    }

    if (openingPromise) {
      return openingPromise
    }

    if (isZoomed?.value) {
      onResetZoom?.()
    }

    const task = (async () => {
      try {
        const pipApi = window.documentPictureInPicture
        if (!pipApi) return false

        const pipWindow = await pipApi.requestWindow({
          width: 440,
          height: 640,
        })

        // 若等待窗口授权期间作用域已销毁，立即关闭刚打开的孤儿窗口
        if (isDisposed) {
          try {
            pipWindow.close()
          } catch {
            // ignore close failure
          }
          return false
        }

        pipWindow.document.documentElement.lang = document.documentElement.lang || 'zh-CN'
        pipWindow.document.title = formatPipTitle(overrideTitle ?? title?.value)
        copyStylesToPipWindow(pipWindow)

        const container = pipWindow.document.createElement('div')
        container.id = 'paper-room-pip-root'
        container.style.cssText = 'width: 100%; height: 100%;'
        pipWindow.document.body.replaceChildren(container)

        pipWindowRef = pipWindow
        pipMountTarget.value = container
        isPipOpen.value = true

        pipWindow.addEventListener('pagehide', handlePipPageHide, { once: true })
        onOpen?.()
        return true
      } catch {
        cleanupPipState(false)
        return false
      } finally {
        openingPromise = null
      }
    })()

    openingPromise = task
    return task
  }

  function closePip(): void {
    teardownPipWindow(true)
  }

  async function togglePip(overrideTitle?: string): Promise<void> {
    if (isPipOpen.value) {
      closePip()
    } else {
      await openPip(overrideTitle)
    }
  }

  if (title) {
    watch(title, (newTitle) => {
      if (isPipOpen.value && pipWindowRef && !pipWindowRef.closed) {
        pipWindowRef.document.title = formatPipTitle(newTitle)
      }
    })
  }

  tryOnScopeDispose(() => {
    isDisposed = true
    teardownPipWindow(false)
  })

  return {
    isPipSupported,
    isPipOpen,
    pipMountTarget,
    openPip,
    closePip,
    togglePip,
  }
}
