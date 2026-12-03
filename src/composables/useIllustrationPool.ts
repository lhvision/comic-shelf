/**
 * 插画资产池 —— 自动发现与随机轮换池。
 * 通过 Vite 虚拟模块插件 virtual:illustrations 在编译期自动感知 public/loading-*.{avif,webp} 资产，
 * 配合 Workbox CacheFirst 运行时懒加载，新增插画直接放入 public 目录即可自动扩容，无需修改任何代码。
 */

import { illustrations as discoveredIllustrations } from 'virtual:illustrations'

const discovered = Array.isArray(discoveredIllustrations) ? discoveredIllustrations : []

const ANIMATED_ILLUSTRATIONS = new Set(['/loading-tiya.webp'])

export const DEFAULT_ILLUSTRATIONS: readonly string[] =
  discovered.length > 0
    ? discovered
    : [
        '/loading-1.avif',
        '/loading-2.avif',
        '/loading-3.avif',
        '/loading-4.avif',
        '/loading-5.avif',
        '/loading-6.avif',
        '/loading-7.avif',
        '/loading-8.avif',
        '/loading-9.avif',
        '/loading-10.avif',
        '/loading-11.avif',
        '/loading-tiya.webp',
      ]

export const STATIC_ILLUSTRATIONS: readonly string[] = DEFAULT_ILLUSTRATIONS.filter(
  (src) => !ANIMATED_ILLUSTRATIONS.has(src),
)

export function useIllustrationPool() {
  const illustrations = DEFAULT_ILLUSTRATIONS
  const staticIllustrations = STATIC_ILLUSTRATIONS.length > 0 ? STATIC_ILLUSTRATIONS : illustrations
  const count = illustrations.length

  function getRandomIllustration(): string {
    if (count === 0) return '/loading-1.avif'
    const index = Math.floor(Math.random() * count)
    return illustrations[index] ?? '/loading-1.avif'
  }

  /** 仅从静态插画池中随机抽取，供全屏背景水印等静止层使用，避免加载大体积动态图 */
  function getRandomStaticIllustration(): string {
    if (staticIllustrations.length === 0) return '/loading-1.avif'
    const index = Math.floor(Math.random() * staticIllustrations.length)
    return staticIllustrations[index] ?? '/loading-1.avif'
  }

  function getIllustration(variantOrIndex?: number | string): string {
    if (typeof variantOrIndex === 'string') {
      if (variantOrIndex.startsWith('/')) return variantOrIndex
      if (variantOrIndex === 'tiya') return '/loading-tiya.webp'
      return `/${variantOrIndex}`
    }
    if (typeof variantOrIndex === 'number' && Number.isFinite(variantOrIndex)) {
      const idx = variantOrIndex > 0 ? (variantOrIndex - 1) % count : 0
      return illustrations[idx] ?? illustrations[0] ?? '/loading-1.avif'
    }
    return getRandomIllustration()
  }

  return {
    illustrations,
    staticIllustrations,
    count,
    getRandomIllustration,
    getRandomStaticIllustration,
    getIllustration,
  }
}
