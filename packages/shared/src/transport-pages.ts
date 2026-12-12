/**
 * The published pages slice of the {@link Transport} port (DOR-5302, spec
 * `publish-and-share` §12.2): the person's pages on DorkOS Publish, on
 * `/api/pages`, for the Published pages screen.
 *
 * Only reading, updating from the page's own source, and taking down. Who can
 * open a page is not changed here.
 *
 * @module shared/transport-pages
 */
import type {
  PageListPage,
  PagePreview,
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
}
