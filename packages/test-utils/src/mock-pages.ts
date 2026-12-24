/**
 * The published pages slice of the mock Transport (DOR-5302), and a factory for one page.
 *
 * @module test-utils/mock-pages
 */
import { vi } from 'vitest';
import type { PageRow } from '@dorkos/shared/publishing-schemas';
import type { Transport } from '@dorkos/shared/transport';

/** The published page methods of the Transport port. */
type PageMethods = Pick<
  Transport,
  | 'listPages'
  | 'getPage'
  | 'pageOpens'
  | 'previewPageUpdate'
  | 'updatePage'
  | 'takeDownPage'
  | 'sharePagePassword'
  | 'sharePageLink'
  | 'addToPageList'
  | 'newPagePassword'
  | 'unsharePage'
  | 'createPageView'
>;

/**
 * One private page at version 1, overridden field by field.
 *
 * @param overrides - The fields this test cares about.
 */
export function createMockPage(overrides: Partial<PageRow> = {}): PageRow {
  return {
    pageId: 'page-q3',
    ref: 'dork:page:page-q3',
    title: 'Q3 deck',
    link: 'https://pages.example.test/p/page-q3',
    waysIn: { list: false, password: false, link: false },
    newestVersion: 1,
    pinnedVersion: null,
    shownVersion: 1,
    shownDigest: 'a'.repeat(64),
    passwordGeneration: 0,
    createdAt: new Date(0).toISOString(),
    lastChangedAt: new Date(0).toISOString(),
    publisher: null,
    room: null,
    kind: 'site',
    ...overrides,
  };
}

/** Mock published page methods: an empty list, and writes a test must stub before using. */
export function pagesTransportMocks(): PageMethods {
  return {
    listPages: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    getPage: vi.fn().mockRejectedValue(new Error('getPage not mocked')),
    pageOpens: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    previewPageUpdate: vi.fn().mockRejectedValue(new Error('previewPageUpdate not mocked')),
    updatePage: vi.fn().mockRejectedValue(new Error('updatePage not mocked')),
    takeDownPage: vi.fn().mockRejectedValue(new Error('takeDownPage not mocked')),
    sharePagePassword: vi.fn().mockRejectedValue(new Error('sharePagePassword not mocked')),
    sharePageLink: vi.fn().mockRejectedValue(new Error('sharePageLink not mocked')),
    addToPageList: vi.fn().mockRejectedValue(new Error('addToPageList not mocked')),
    newPagePassword: vi.fn().mockRejectedValue(new Error('newPagePassword not mocked')),
    unsharePage: vi.fn().mockRejectedValue(new Error('unsharePage not mocked')),
    createPageView: vi.fn().mockRejectedValue(new Error('createPageView not mocked')),
  };
}
