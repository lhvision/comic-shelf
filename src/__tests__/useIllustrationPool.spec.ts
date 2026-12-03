import { describe, it, expect } from 'vite-plus/test'
import { useIllustrationPool, DEFAULT_ILLUSTRATIONS } from '@/composables/useIllustrationPool'

describe('useIllustrationPool', () => {
  it('returns default illustrations and valid count', () => {
    const { illustrations, count } = useIllustrationPool()
    expect(illustrations.length).toBeGreaterThanOrEqual(4)
    expect(count).toBe(illustrations.length)
    expect(illustrations).toEqual(DEFAULT_ILLUSTRATIONS)
  })

  it('getRandomIllustration returns a valid url from the pool', () => {
    const { illustrations, getRandomIllustration } = useIllustrationPool()
    const random = getRandomIllustration()
    expect(illustrations).toContain(random)
  })

  it('getRandomStaticIllustration excludes animated tiya illustration', () => {
    const { staticIllustrations, getRandomStaticIllustration } = useIllustrationPool()
    expect(staticIllustrations).not.toContain('/loading-tiya.webp')
    for (let i = 0; i < 20; i++) {
      expect(getRandomStaticIllustration()).not.toBe('/loading-tiya.webp')
    }
  })

  it('getIllustration resolves 1-based index correctly', () => {
    const { getIllustration } = useIllustrationPool()
    expect(getIllustration(1)).toBe('/loading-1.avif')
    expect(getIllustration(2)).toBe('/loading-2.avif')
    expect(getIllustration(3)).toBe('/loading-3.avif')
    expect(getIllustration(4)).toBe('/loading-4.avif')
  })

  it('getIllustration handles custom path string', () => {
    const { getIllustration } = useIllustrationPool()
    expect(getIllustration('/custom-loading.webp')).toBe('/custom-loading.webp')
    expect(getIllustration('custom-loading.webp')).toBe('/custom-loading.webp')
  })
})
