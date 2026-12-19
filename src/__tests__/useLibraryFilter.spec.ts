import { describe, it, expect } from 'vite-plus/test'
import { useLibraryFilter } from '@/composables/useLibraryFilter'
import { ref } from 'vue'
import type { LibrarySummary, ImageSearchResultItem } from '@/types'

describe('useLibraryFilter', () => {
  const items: LibrarySummary[] = [
    {
      source: 'jm',
      source_id: '1',
      display_id: '1',
      title: 'Book A',
      authors: [],
      works: [],
      actors: [],
      tags: ['tag1'],
      favorite: false,
      page_count: 10,
      views: '0',
      likes: '0',
      uploaded_at: '',
      published_at: '',
      updated_at: '',
      imported_at: '',
      cover_paths: [],
      cached_pages: 10,
      cover_count: 1,
    },
    {
      source: 'jm',
      source_id: '2',
      display_id: '2',
      title: 'Book B',
      authors: [],
      works: [],
      actors: [],
      tags: ['tag2'],
      favorite: false,
      page_count: 20,
      views: '0',
      likes: '0',
      uploaded_at: '',
      published_at: '',
      updated_at: '',
      imported_at: '',
      cover_paths: [],
      cached_pages: 0,
      cover_count: 1,
    },
    {
      source: 'jm',
      source_id: '3',
      display_id: '3',
      title: 'Book C',
      authors: [],
      works: [],
      actors: [],
      tags: ['tag1'],
      favorite: false,
      page_count: 30,
      views: '0',
      likes: '0',
      uploaded_at: '',
      published_at: '',
      updated_at: '',
      imported_at: '',
      cover_paths: [],
      cached_pages: 15,
      cover_count: 1,
    },
  ]

  it('filters and sorts by image search results', () => {
    const itemsRef = ref(items)
    const activeSourceRef = ref('')
    const searchResultsRef = ref<ImageSearchResultItem[]>([
      { source: 'jm', source_id: '2', page_index: 5, score: 0.95, is_cover: false },
      { source: 'jm', source_id: '1', page_index: 1, score: 0.85, is_cover: true },
    ])

    const { filtered, imageSearchMatchMap } = useLibraryFilter(
      itemsRef,
      activeSourceRef,
      searchResultsRef,
    )

    // Should only contain items in search results
    expect(filtered.value.length).toBe(2)
    // Should be sorted by score descending (Book B then Book A)
    expect(filtered.value[0]?.source_id).toBe('2')
    expect(filtered.value[1]?.source_id).toBe('1')

    // Match map correctly built
    expect(imageSearchMatchMap.value.get('jm_2')?.bestScore).toBe(0.95)
    expect(imageSearchMatchMap.value.get('jm_2')?.bestMatchPage).toBe(5)
  })

  it('applies other filters correctly alongside image search', () => {
    const itemsRef = ref(items)
    const activeSourceRef = ref('')
    const searchResultsRef = ref<ImageSearchResultItem[]>([
      { source: 'jm', source_id: '2', page_index: 5, score: 0.95, is_cover: false },
      { source: 'jm', source_id: '1', page_index: 1, score: 0.85, is_cover: true },
    ])

    const { filtered, activeTags } = useLibraryFilter(itemsRef, activeSourceRef, searchResultsRef)

    // apply tag filter
    activeTags.value = ['tag1']

    // Only Book A matches both image search AND tag1
    expect(filtered.value.length).toBe(1)
    expect(filtered.value[0]?.source_id).toBe('1')
  })

  it('filters by multiple tags using AND intersection logic', () => {
    const multiTagItems: LibrarySummary[] = [
      {
        ...items[0]!,
        source_id: 'm1',
        tags: ['纯爱', '全彩'],
      },
      {
        ...items[1]!,
        source_id: 'm2',
        tags: ['纯爱'],
      },
      {
        ...items[2]!,
        source_id: 'm3',
        tags: ['同人', '全彩'],
      },
    ]

    const itemsRef = ref(multiTagItems)
    const activeSourceRef = ref('')
    const { filtered, activeTags } = useLibraryFilter(itemsRef, activeSourceRef)

    // Select single tag '纯爱' -> m1, m2
    activeTags.value = ['纯爱']
    expect(filtered.value.length).toBe(2)

    // Select multiple tags '纯爱' + '全彩' -> only m1 (AND intersection)
    activeTags.value = ['纯爱', '全彩']
    expect(filtered.value.length).toBe(1)
    expect(filtered.value[0]?.source_id).toBe('m1')

    // Select non-intersecting tags -> 0 matches
    activeTags.value = ['纯爱', '短篇']
    expect(filtered.value.length).toBe(0)
  })

  it('deprioritizes completed comics in default recent sort', () => {
    const list: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: '1',
        display_id: '1',
        title: 'Old Unread Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 20,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-01-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 0,
        cover_count: 1,
        last_page: 0, // 未读
      },
      {
        source: 'jm',
        source_id: '2',
        display_id: '2',
        title: 'Newest Completed Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 10,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-03-01T00:00:00Z', // 最新添加
        cover_paths: [],
        cached_pages: 10,
        cover_count: 1,
        last_page: 10, // 已读完 (10 >= 10)
      },
      {
        source: 'jm',
        source_id: '3',
        display_id: '3',
        title: 'Mid In-Progress Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 30,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-02-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 5,
        cover_count: 1,
        last_page: 15, // 在读
      },
    ]

    const itemsRef = ref(list)
    const activeSourceRef = ref('')
    const { filtered, sortBy } = useLibraryFilter(itemsRef, activeSourceRef)

    expect(sortBy.value).toBe('recent')
    // Active (unread + in-progress) sorted by imported_at desc: Book 3 (Feb), then Book 1 (Jan)
    // Completed sunk to the bottom: Book 2 (March, but completed!)
    expect(filtered.value.map((b) => b.source_id)).toEqual(['3', '1', '2'])
  })

  it('prioritizes recently read in-progress comic to the first position in default recent sort', () => {
    const list: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: 'unread_new',
        display_id: '1',
        title: 'Brand New Unread Comic',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 20,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-10-30T10:00:00Z',
        cover_paths: [],
        cached_pages: 0,
        cover_count: 1,
        last_page: 0,
      },
      {
        source: 'jm',
        source_id: 'reading_old_read',
        display_id: '2',
        title: 'Read Yesterday In-Progress',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 50,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-01-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 5,
        cover_count: 1,
        last_page: 10,
        read_updated_at: 1000,
      },
      {
        source: 'jm',
        source_id: 'reading_just_now',
        display_id: '3',
        title: 'Read Just Now In-Progress',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 50,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-02-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 5,
        cover_count: 1,
        last_page: 25,
        read_updated_at: 2000,
      },
    ]

    const itemsRef = ref(list)
    const activeSourceRef = ref('')
    const { filtered } = useLibraryFilter(itemsRef, activeSourceRef)

    expect(filtered.value.map((b) => b.source_id)).toEqual([
      'reading_just_now',
      'unread_new',
      'reading_old_read',
    ])
  })

  it('breaks tie by imported_at DESC when multiple in-progress comics share identical read_updated_at', () => {
    const list: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: 'reading_tied_older_import',
        display_id: '1',
        title: 'Tied Older Import Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 50,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-01-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 5,
        cover_count: 1,
        last_page: 10,
        read_updated_at: 3000,
      },
      {
        source: 'jm',
        source_id: 'reading_tied_newer_import',
        display_id: '2',
        title: 'Tied Newer Import Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 50,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-03-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 5,
        cover_count: 1,
        last_page: 20,
        read_updated_at: 3000,
      },
      {
        source: 'jm',
        source_id: 'unread_between',
        display_id: '3',
        title: 'Unread Between Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 50,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-02-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 0,
        cover_count: 1,
        last_page: 0,
      },
    ]

    const itemsRef = ref(list)
    const activeSourceRef = ref('')
    const { filtered } = useLibraryFilter(itemsRef, activeSourceRef)

    // reading_tied_newer_import 拥有最新 imported_at，打破平局享有第 1 位置顶；
    // unread_between 比 reading_tied_older_import 入库更晚，在 Tier 2 优先排布
    expect(filtered.value.map((b) => b.source_id)).toEqual([
      'reading_tied_newer_import',
      'unread_between',
      'reading_tied_older_import',
    ])
  })

  it('prioritizes comics with unread new chapters to the top in default recent sort', () => {
    const list: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: '1',
        display_id: '1',
        title: 'Newest In-Progress Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 20,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-03-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 0,
        cover_count: 1,
        last_page: 5,
        read_total_pages: 20,
      },
      {
        source: 'jm',
        source_id: '2',
        display_id: '2',
        title: 'Old Book With Newly Appended Chapters',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 50, // 增至 50P
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2025-01-01T00:00:00Z', // 极早入库
        cover_paths: [],
        cached_pages: 0,
        cover_count: 1,
        last_page: 30,
        read_total_pages: 30, // 上次读完时只有 30P -> 有新章节未读！
      },
      {
        source: 'jm',
        source_id: '3',
        display_id: '3',
        title: 'Completed Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 10,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-02-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 10,
        cover_count: 1,
        last_page: 10,
        read_total_pages: 10, // 已读完且无新章节
      },
    ]

    const itemsRef = ref(list)
    const activeSourceRef = ref('')
    const { filtered } = useLibraryFilter(itemsRef, activeSourceRef)

    // Book 2 (有新章节未读) 哪怕入库最早，必须置顶排在最前 (Tier 0)
    // 接着是常规在读 Book 1 (Tier 1)
    // 已读完 Book 3 置底 (Tier 2)
    expect(filtered.value.map((b) => b.source_id)).toEqual(['2', '1', '3'])
  })

  it('filters by readingStatus completed combined with favorites correctly', () => {
    const list: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: '1',
        display_id: '1',
        title: 'Unread Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: true,
        page_count: 10,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-01-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 0,
        cover_count: 1,
        last_page: 0,
      },
      {
        source: 'jm',
        source_id: '2',
        display_id: '2',
        title: 'Completed Book Favorite',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: true,
        page_count: 10,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-02-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 10,
        cover_count: 1,
        last_page: 10,
      },
      {
        source: 'jm',
        source_id: '3',
        display_id: '3',
        title: 'Completed Book Non-Favorite',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 20,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-03-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 20,
        cover_count: 1,
        last_page: 20,
      },
    ]

    const itemsRef = ref(list)
    const activeSourceRef = ref('')
    const { filtered, readingStatus, favoritesOnly } = useLibraryFilter(itemsRef, activeSourceRef)

    // Initially all 3
    expect(filtered.value.length).toBe(3)

    // Filter by completed status
    readingStatus.value = 'completed'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['3', '2'])

    // Combine completed and favorite
    favoritesOnly.value = true
    expect(filtered.value.map((b) => b.source_id)).toEqual(['2'])

    // Reset readingStatus: Book 1 (unread active) comes before Book 2 (completed)
    readingStatus.value = 'all'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['1', '2'])
  })

  it('filters by readingStatus dimension correctly', () => {
    const list: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: '1',
        display_id: '1',
        title: 'Unread Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 10,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-01-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 0,
        cover_count: 1,
        last_page: 0,
      },
      {
        source: 'jm',
        source_id: '2',
        display_id: '2',
        title: 'In-Progress Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 20,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-02-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 10,
        cover_count: 1,
        last_page: 5,
      },
      {
        source: 'jm',
        source_id: '3',
        display_id: '3',
        title: 'Completed Book',
        authors: [],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 30,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-03-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 30,
        cover_count: 1,
        last_page: 30,
      },
    ]

    const itemsRef = ref(list)
    const activeSourceRef = ref('')
    const { filtered, readingStatus } = useLibraryFilter(itemsRef, activeSourceRef)

    // Default 'all'
    expect(filtered.value.length).toBe(3)

    // Filter 'reading' (in-progress only)
    readingStatus.value = 'reading'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['2'])

    // Filter 'completed'
    readingStatus.value = 'completed'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['3'])

    // Back to 'all'
    readingStatus.value = 'all'
    expect(filtered.value.length).toBe(3)
  })

  it('sorts by cached page completion ratio correctly when requested', () => {
    const itemsRef = ref(items) // Book A (cached 10/10), Book B (cached 0/20), Book C (cached 15/30)
    const activeSourceRef = ref('')
    const { filtered, sortBy } = useLibraryFilter(itemsRef, activeSourceRef)

    expect(filtered.value.length).toBe(3)
    sortBy.value = 'cached'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['1', '3', '2'])
  })

  it('matches chapter titles in search query (T11 specification)', () => {
    const list: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: '1',
        display_id: '1',
        title: '长篇冒险故事',
        authors: ['作者A'],
        works: [],
        actors: [],
        tags: ['冒险'],
        favorite: false,
        page_count: 100,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '',
        cover_paths: [],
        cached_pages: 50,
        cover_count: 1,
        chapter_titles: ['第 1 话 起源', '第 2 话 启程', '第 5 话 迷宫探索'],
      },
      {
        source: 'jm',
        source_id: '2',
        display_id: '2',
        title: '都市日常',
        authors: ['作者B'],
        works: [],
        actors: [],
        tags: ['日常'],
        favorite: false,
        page_count: 50,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '',
        cover_paths: [],
        cached_pages: 20,
        cover_count: 1,
        chapter_titles: ['第 1 话 相遇'],
      },
    ]

    const itemsRef = ref(list)
    const activeSourceRef = ref('')
    const { filtered, search } = useLibraryFilter(itemsRef, activeSourceRef)

    // Searching '第 5 话' should match Book 1 via chapter_titles
    search.value = '第 5 话'
    expect(filtered.value.length).toBe(1)
    expect(filtered.value[0]?.source_id).toBe('1')

    // Searching non-existent chapter
    search.value = '第 99 话'
    expect(filtered.value.length).toBe(0)
  })

  it('sorts titles naturally with numeric awareness (e.g. 2 before 10)', () => {
    const list: LibrarySummary[] = [
      { ...items[0]!, source_id: '10', title: '第 10 卷' },
      { ...items[0]!, source_id: '2', title: '第 2 卷' },
      { ...items[0]!, source_id: '1', title: '第 1 卷' },
    ]
    const itemsRef = ref(list)
    const activeSourceRef = ref('')
    const { filtered, sortBy } = useLibraryFilter(itemsRef, activeSourceRef)

    sortBy.value = 'title'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['1', '2', '10'])
  })

  it('correctly maps filtered items to lightweight ID array via filterAndSortLibraryIds', async () => {
    const { filterAndSortLibraryIds } = await import('@/utils/libraryFilterCore')
    const ids = filterAndSortLibraryIds(items, {
      activeSource: '',
      search: '',
      activeTags: ['tag2'],
      favoritesOnly: false,
      readingStatus: 'all',
      sortBy: 'recent',
    })
    expect(ids).toEqual(['jm:2'])
  })

  it('handles large collections (>1000 items) gracefully in node/vitest environment via synchronous fallback', () => {
    // Generate 1200 items
    const largeList: LibrarySummary[] = Array.from({ length: 1200 }, (_, i) => ({
      source: 'jm',
      source_id: String(i + 1),
      display_id: String(i + 1),
      title: `Book ${i + 1}`,
      authors: [`Author ${i % 5}`],
      works: [],
      actors: [],
      tags: [i % 2 === 0 ? 'even' : 'odd'],
      favorite: i % 10 === 0,
      page_count: 20,
      views: '0',
      likes: '0',
      uploaded_at: '',
      published_at: '',
      updated_at: '',
      imported_at: '2026-01-01T00:00:00Z',
      cover_paths: [],
      cached_pages: 0,
      cover_count: 1,
      last_page: 0,
    }))

    const itemsRef = ref(largeList)
    const activeSourceRef = ref('')
    const { filtered, search, activeTags } = useLibraryFilter(itemsRef, activeSourceRef)

    // Initially all 1200 items in Node environment without Worker support
    expect(filtered.value.length).toBe(1200)

    // Tag filter
    activeTags.value = ['odd']
    expect(filtered.value.length).toBe(600)

    // Search filter
    search.value = 'Book 12'
    // Matches Book 12, Book 121, Book 123, Book 125, Book 127, Book 129, etc.
    expect(filtered.value.length).toBeGreaterThan(0)
    for (const book of filtered.value) {
      expect(book.title).toContain('Book 12')
      expect(book.tags).toContain('odd')
    }
  })

  it('safely handles special regex characters and symbols in search needle without crashing', () => {
    const list: LibrarySummary[] = [
      {
        ...items[0]!,
        source_id: 'special-1',
        title: 'Book [Special] (Vol. 1) + Extras *',
        tags: ['c++'],
      },
      { ...items[1]!, source_id: 'special-2', title: 'Normal Book' },
    ]
    const itemsRef = ref(list)
    const activeSourceRef = ref('')
    const { filtered, search } = useLibraryFilter(itemsRef, activeSourceRef)

    // Regex chars: [ ] ( ) + * ? \
    search.value = '[special]'
    expect(filtered.value.length).toBe(1)
    expect(filtered.value[0]?.source_id).toBe('special-1')

    search.value = '(vol. 1) +'
    expect(filtered.value.length).toBe(1)

    search.value = '*'
    expect(filtered.value.length).toBe(1)

    search.value = 'c++'
    expect(filtered.value.length).toBe(1)
  })

  it('safely ignores null or undefined items in library array without throwing', () => {
    const corruptedList = [
      items[0]!,
      null as unknown as LibrarySummary,
      undefined as unknown as LibrarySummary,
      items[1]!,
    ]
    const itemsRef = ref(corruptedList)
    const activeSourceRef = ref('')
    const { filtered, totalBooks } = useLibraryFilter(itemsRef, activeSourceRef)

    expect(totalBooks.value).toBe(2)
    expect(filtered.value.length).toBe(2)
    expect(filtered.value.map((b) => b.source_id)).toEqual(['1', '2'])
  })

  it('filters by scoped fields (id, author, tag) strictly when searchScope is provided', () => {
    const testList: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: '101',
        display_id: 'JM101',
        title: '纯爱物语',
        authors: ['水龙敬'],
        works: [],
        actors: [],
        tags: ['治愈'],
        favorite: false,
        page_count: 20,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-01-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 0,
        cover_count: 1,
        last_page: 0,
      },
      {
        source: 'jm',
        source_id: '102',
        display_id: 'JM102',
        title: '水龙敬精选集',
        authors: ['其他作者'],
        works: [],
        actors: [],
        tags: ['纯爱'],
        favorite: false,
        page_count: 25,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-01-02T00:00:00Z',
        cover_paths: [],
        cached_pages: 0,
        cover_count: 1,
        last_page: 0,
      },
    ]

    const itemsRef = ref(testList)
    const activeSourceRef = ref('')
    const searchRef = ref('水龙敬')
    const scopeRef = ref<'all' | 'id' | 'author' | 'tag'>('author')

    const { filtered } = useLibraryFilter(itemsRef, activeSourceRef, undefined, {
      search: searchRef,
      searchScope: scopeRef,
    })

    // scope = 'author': only book 101 has author '水龙敬', book 102 only has it in title
    expect(filtered.value.map((b) => b.source_id)).toEqual(['101'])

    // scope = 'tag': searching '纯爱' only matches book 102 which has tag '纯爱'
    searchRef.value = '纯爱'
    scopeRef.value = 'tag'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['102'])

    // scope = 'id': searching '101' matches book 101
    searchRef.value = '101'
    scopeRef.value = 'id'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['101'])
  })

  it('ranks search results by relevance tiers: title/id > author > tag when scope is all', () => {
    const testList: LibrarySummary[] = [
      {
        source: 'jm',
        source_id: '1',
        display_id: 'JM1',
        title: '无关作品',
        authors: ['其他'],
        works: [],
        actors: [],
        tags: ['魔女'], // Tier 3: tag match
        favorite: false,
        page_count: 20,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-01-03T00:00:00Z',
        cover_paths: [],
        cached_pages: 0,
        cover_count: 1,
        last_page: 0,
      },
      {
        source: 'jm',
        source_id: '2',
        display_id: 'JM2',
        title: '魔女的茶会', // Tier 1: title contains
        authors: ['小明'],
        works: [],
        actors: [],
        tags: ['日常'],
        favorite: false,
        page_count: 20,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-01-01T00:00:00Z',
        cover_paths: [],
        cached_pages: 0,
        cover_count: 1,
        last_page: 0,
      },
      {
        source: 'jm',
        source_id: '3',
        display_id: 'JM3',
        title: '魔女', // Tier 0: exact match
        authors: ['小红'],
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 20,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-01-02T00:00:00Z',
        cover_paths: [],
        cached_pages: 0,
        cover_count: 1,
        last_page: 0,
      },
      {
        source: 'jm',
        source_id: '4',
        display_id: 'JM4',
        title: '某个森林故事',
        authors: ['魔女研究会'], // Tier 2: author match
        works: [],
        actors: [],
        tags: [],
        favorite: false,
        page_count: 20,
        views: '0',
        likes: '0',
        uploaded_at: '',
        published_at: '',
        updated_at: '',
        imported_at: '2026-01-04T00:00:00Z',
        cover_paths: [],
        cached_pages: 0,
        cover_count: 1,
        last_page: 0,
      },
    ]

    const itemsRef = ref(testList)
    const activeSourceRef = ref('')
    const searchRef = ref('魔女')

    const { filtered } = useLibraryFilter(itemsRef, activeSourceRef, undefined, {
      search: searchRef,
    })

    // Expected order:
    // 3: Tier 0 (exact match '魔女')
    // 2: Tier 1 (title contains '魔女')
    // 4: Tier 2 (author contains '魔女')
    // 1: Tier 3 (tag contains '魔女')
    expect(filtered.value.map((b) => b.source_id)).toEqual(['3', '2', '4', '1'])
  })

  it('folds non-Latin Unicode scripts accurately in search (Roman numerals, Greek, Cyrillic, Cherokee)', () => {
    const unicodeList: LibrarySummary[] = [
      { ...items[0]!, source_id: 'roman', title: '幻想物语 Vol. Ⅱ', authors: ['作者Ⅰ'] },
      { ...items[0]!, source_id: 'greek', title: 'Ω 计划', tags: ['ΑΒΓ'] },
      { ...items[0]!, source_id: 'cyrillic', title: 'Москва АБВ', authors: ['Иван'] },
      { ...items[0]!, source_id: 'cherokee', title: '测试 \u13A0 卷' },
    ]
    const itemsRef = ref(unicodeList)
    const activeSourceRef = ref('')
    const searchRef = ref('')
    const scopeRef = ref<'all' | 'id' | 'author' | 'tag'>('all')
    const { filtered } = useLibraryFilter(itemsRef, activeSourceRef, undefined, {
      search: searchRef,
      searchScope: scopeRef,
    })

    // Roman numeral upper/lower (U+2161 Ⅱ <-> U+2171 ⅱ)
    searchRef.value = 'Ⅱ'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['roman'])
    searchRef.value = 'ⅱ'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['roman'])

    // Greek (U+03A9 Ω <-> U+03C9 ω)
    searchRef.value = 'Ω'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['greek'])
    searchRef.value = 'ω'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['greek'])

    // Cyrillic (U+0410 А <-> U+0430 а)
    searchRef.value = 'абв'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['cyrillic'])
    scopeRef.value = 'author'
    searchRef.value = 'иван'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['cyrillic'])

    // Cherokee upper U+13A0 <-> lowercase target U+AB70 (must NOT treat U+AB70 as caseless CJK)
    scopeRef.value = 'all'
    searchRef.value = '\uAB70'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['cherokee'])
    searchRef.value = '\u13A0'
    expect(filtered.value.map((b) => b.source_id)).toEqual(['cherokee'])
  })

  it('falls back cleanly when sorting >64 items by pages with fractional page_count', () => {
    const list: LibrarySummary[] = Array.from({ length: 70 }, (_, i) => ({
      ...items[0]!,
      source_id: `p-${i}`,
      title: `Book ${i}`,
      page_count: i === 10 ? 25.5 : i === 20 ? 25.25 : i,
    }))
    const itemsRef = ref(list)
    const activeSourceRef = ref('')
    const { filtered, sortBy } = useLibraryFilter(itemsRef, activeSourceRef)

    sortBy.value = 'pages'
    const result = filtered.value
    expect(result.length).toBe(70)
    for (let i = 1; i < result.length; i++) {
      expect(result[i - 1]!.page_count).toBeGreaterThanOrEqual(result[i]!.page_count)
    }
    const idx25_5 = result.findIndex((b) => b.source_id === 'p-10')
    const idx25_25 = result.findIndex((b) => b.source_id === 'p-20')
    const idx25 = result.findIndex((b) => b.source_id === 'p-25')
    const idx26 = result.findIndex((b) => b.source_id === 'p-26')
    expect(idx26).toBeLessThan(idx25_5)
    expect(idx25_5).toBeLessThan(idx25_25)
    expect(idx25_25).toBeLessThan(idx25)
  })

  it('orders negative cached_pages strictly after zero when sorting by cached ratio', () => {
    const list: LibrarySummary[] = [
      { ...items[0]!, source_id: 'neg-large', page_count: 10, cached_pages: -8 }, // -0.8
      { ...items[0]!, source_id: 'empty', page_count: 10, cached_pages: 0 }, // 0
      { ...items[0]!, source_id: 'partial', page_count: 10, cached_pages: 4 }, // 0.4
      { ...items[0]!, source_id: 'neg-small', page_count: 10, cached_pages: -2 }, // -0.2
      { ...items[0]!, source_id: 'full', page_count: 10, cached_pages: 10 }, // 1.0
      { ...items[0]!, source_id: 'over', page_count: 10, cached_pages: 12 }, // 1.2
    ]
    const itemsRef = ref(list)
    const activeSourceRef = ref('')
    const { filtered, sortBy } = useLibraryFilter(itemsRef, activeSourceRef)

    sortBy.value = 'cached'
    expect(filtered.value.map((b) => b.source_id)).toEqual([
      'over',
      'full',
      'partial',
      'empty',
      'neg-small',
      'neg-large',
    ])
  })

  it('accepts getter inputs for reactive library and source filters', () => {
    const source = ref('jm')
    const { filtered, totalBooks } = useLibraryFilter(
      () => items,
      () => source.value,
    )

    expect(totalBooks.value).toBe(3)
    expect(filtered.value).toHaveLength(3)

    source.value = 'local'
    expect(filtered.value).toHaveLength(0)
  })
})
