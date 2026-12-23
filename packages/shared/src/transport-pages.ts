/**
 * The published pages slice of the {@link Transport} port (DOR-5302, spec
 * `publish-and-share` §12.2): the person's pages on DorkOS Publish, on
 * `/api/pages`, for the Published pages screen.
 *
 * Reading a page, its versions and who opened it, updating from the page's own
 * source, taking down, and sharing: a password on, a new one, the link on, an
 * address or domain on the list, and off. A new password comes back to a person once.
 * The owner's own view of a page, for the canvas, is here too.
 *
 * @module shared/transport-pages
 */
import type {
  PageDetail,
  PageListAddInput,
  PageListAddOutput,
  PageListPage,
  PageOpensPage,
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
  // TEMP (DOR-5778): roomId/agentId are the DOR-5777 server filter, names provisional.
  listPages(query?: {
    cursor?: string;
    limit?: number;
    roomId?: string;
    agentId?: string;
  }): Promise<PageListPage>;

  /**
   * One page, with its versions, newest first.
   *
   * @param pageId - The page.
   */
  getPage(pageId: string): Promise<PageDetail>;

  /**
   * Who opened a page, newest first. A link or password opener is never named.
   *
   * @param pageId - The page.
   * @param query - The page of the log: `cursor` from the last one, `limit` 1 to 200.
   */
  pageOpens(pageId: string, query?: { cursor?: string; limit?: number }): Promise<PageOpensPage>;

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
   * Let anyone with a page's link open it. This turns its password off.
   *
   * @param pageId - The page.
   */
  sharePageLink(pageId: string): Promise<PageShareOutput>;

  /**
   * Let one email address, or anyone at one domain, open a page.
   *
   * @param input - The page, and the address or domain to add.
   */
  addToPageList(input: PageListAddInput): Promise<PageListAddOutput>;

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

  /**
   * A short-lived address into a fresh copy of one of this install's own
   * pages, for the canvas's frame. Only the install's owner gets one: anyone
   * else is refused (`401`/`403`), and a page with no copyable source is `404`.
   * An answer off the server's own origin is thrown, never returned. The `url`
   * is absolute on the server's origin and works for 30 minutes;
   * `matchesPublished` says whether the copy is the version the page shows now.
   *
   * @param pageId - The page.
   */
  createPageView(pageId: string): Promise<{ url: string; matchesPublished: boolean }>;
}
