/**
 * The published pages slice of the {@link Transport} port (DOR-5302, spec
 * `publish-and-share` §12.2): the person's pages on DorkOS Publish, on
 * `/api/pages`, for the Published pages screen.
 *
 * Reading, updating from the page's own source, taking down, and sharing by
 * password: on, a new one, and off. A new password comes back to a person once.
 *
 * @module shared/transport-pages
 */
import type {
  PageListPage,
  PagePreview,
  PageShareOutput,
  PageUpdateInput,
  PageUpdateOutput,
} from './publishing-schemas.js';

/** The published page methods every Transport implements. */
export interface PagesTransport {
  /**
   * One page of the person's published pages.
   *
   * @param query - The page: `cursor` from the last page, `limit` 1 to 200.
   */
  listPages(query?: { cursor?: string; limit?: number }): Promise<PageListPage>;

  /**
   * What a new version of a page would hold, copied again from its recorded
   * source. Its `digest` is what {@link PagesTransport.updatePage} expects.
   *
   * @param pageId - The page.
   */
  previewPageUpdate(pageId: string): Promise<PagePreview>;

  /**
   * Publish a new version of a page from its own source.
   *
   * @param input - The page, the preview's digest, and the page as last seen.
   */
  updatePage(input: PageUpdateInput): Promise<PageUpdateOutput>;

  /**
   * Take a page down: its link stops working and its files are deleted.
   *
   * @param pageId - The page.
   */
  takeDownPage(pageId: string): Promise<void>;

  /**
   * Turn on a password for a page; the answer carries it, once.
   *
   * @param pageId - The page.
   */
  sharePagePassword(pageId: string): Promise<PageShareOutput>;

  /**
   * Give a shared page a new password; the old one stops working.
   *
   * @param pageId - The page.
   */
  newPagePassword(pageId: string): Promise<PageShareOutput>;

  /**
   * Stop sharing a page: only its owner can open it again.
   *
   * @param pageId - The page.
   */
  unsharePage(pageId: string): Promise<PageShareOutput>;
}
