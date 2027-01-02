/**
 * Published pages Transport method factory (DOR-5302).
 *
 * The app's side of `/api/pages` and `/api/page-previews`, through the
 * generated API client, and the owner's own view of a page for the canvas.
 *
 * @module shared/lib/transport/page-methods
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
} from '@dorkos/shared/publishing-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { createTransportApiClient } from './api-client';

/** Where the owner's own copy of a page is served (`PagesTransport.createPageView`). */
type PageViewAddress = Awaited<ReturnType<Transport['createPageView']>>;

/** A new version copies the page's files again and sends them, so it may outlast the usual timeout. */
const COPY_TIMEOUT_MS = 5 * 60_000;

/**
 * A page change's own answer. Throws for a `202`, which asks for a yes instead:
 * nothing has changed, and a yes alone would not run it, because the app never
 * sends the call again. The owner is not asked, so signing in is the way on.
 *
 * @param answer - What the call answered.
 * @param done - A field only a finished change answers.
 */
function finished<T extends object>(answer: object, done: keyof T & string): T {
  if (done in answer) return answer as T;
  const message = 'Nothing changed. Enter the computer password, then try again.';
  throw Object.assign(new Error(message), { status: 202 });
}

/**
 * Create the published page methods bound to a base URL.
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 */
export function createPageMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  const copyApi = createTransportApiClient(baseUrl, COPY_TIMEOUT_MS);
  return {
    async listPages(
      query: { cursor?: string; limit?: number; roomId?: string; agentId?: string } = {}
    ): Promise<PageListPage> {
      const answer = await api.call('page.list', { query });
      return answer as PageListPage;
    },

    async getPage(pageId: string): Promise<PageDetail> {
      const answer = await api.call('page.get', { path: { pageId } });
      return answer as PageDetail;
    },

    async pageOpens(
      pageId: string,
      query: { cursor?: string; limit?: number } = {}
    ): Promise<PageOpensPage> {
      const answer = await api.call('page.opens', { path: { pageId }, query });
      return answer as PageOpensPage;
    },

    async previewPageUpdate(pageId: string): Promise<PagePreview> {
      const answer = await copyApi.call('page.preview', { body: { pageId } });
      return answer as PagePreview;
    },

    async updatePage({ pageId, ...body }: PageUpdateInput): Promise<PageUpdateOutput> {
      const answer = await copyApi.call('page.update', { path: { pageId }, body });
      return finished<PageUpdateOutput>(answer, 'page');
    },

    async takeDownPage(pageId: string): Promise<void> {
      const answer = await api.call('page.take_down', { path: { pageId } });
      finished<{ takenDown: true }>(answer, 'takenDown');
    },

    async sharePagePassword(pageId: string): Promise<PageShareOutput> {
      const answer = await api.call('page.share_password', { path: { pageId }, body: {} });
      return finished<PageShareOutput>(answer, 'page');
    },

    async sharePageLink(pageId: string): Promise<PageShareOutput> {
      const answer = await api.call('page.share_link', { path: { pageId }, body: {} });
      return finished<PageShareOutput>(answer, 'page');
    },

    async addToPageList({ pageId, add }: PageListAddInput): Promise<PageListAddOutput> {
      const answer = await api.call('page.list_add', { path: { pageId }, body: { add } });
      return finished<PageListAddOutput>(answer, 'page');
    },

    async newPagePassword(pageId: string): Promise<PageShareOutput> {
      const answer = await api.call('page.new_password', { path: { pageId }, body: {} });
      return finished<PageShareOutput>(answer, 'page');
    },

    async unsharePage(pageId: string): Promise<PageShareOutput> {
      const answer = await api.call('page.unshare', { path: { pageId }, body: {} });
      return finished<PageShareOutput>(answer, 'page');
    },

    async createPageView(pageId: string): Promise<PageViewAddress> {
      // A fresh copy of the page's whole source, so it gets the copy's timeout.
      const answer = (await copyApi.call('page.view_token', {
        path: { pageId },
      })) as PageViewAddress;
      // The server answers a path. Made absolute on the server's origin, because the
      // desktop app's window and its server sit on two origins.
      const server = new URL(baseUrl, globalThis.location?.href);
      const url = new URL(answer.url, server);
      if (url.origin !== server.origin) throw new Error('The page view is not on this server.');
      return { url: url.href, matchesPublished: answer.matchesPublished };
    },
  };
}
