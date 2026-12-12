/**
 * Published pages Transport method factory (DOR-5302).
 *
 * The app's side of `/api/pages` and `/api/page-previews`, through the
 * generated API client.
 *
 * @module shared/lib/transport/page-methods
 */
import type {
  PageListPage,
  PagePreview,
  PageShareOutput,
  PageUpdateInput,
  PageUpdateOutput,
} from '@dorkos/shared/publishing-schemas';
import { createTransportApiClient } from './api-client';

/** A new version copies the page's files again and sends them, so it may outlast the usual timeout. */
const COPY_TIMEOUT_MS = 5 * 60_000;

/**
 * Create the published page methods bound to a base URL.
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 */
export function createPageMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  const copyApi = createTransportApiClient(baseUrl, COPY_TIMEOUT_MS);
  return {
    async listPages(query: { cursor?: string; limit?: number } = {}): Promise<PageListPage> {
      const answer = await api.call('page.list', { query });
      return answer as PageListPage;
    },

    async previewPageUpdate(pageId: string): Promise<PagePreview> {
      const answer = await copyApi.call('page.preview', { body: { pageId } });
      return answer as PagePreview;
    },

    async updatePage({ pageId, ...body }: PageUpdateInput): Promise<PageUpdateOutput> {
      const answer = await copyApi.call('page.update', { path: { pageId }, body });
      return answer as PageUpdateOutput;
    },

    async takeDownPage(pageId: string): Promise<void> {
      await api.call('page.take_down', { path: { pageId } });
    },

    async sharePagePassword(pageId: string): Promise<PageShareOutput> {
      const answer = await api.call('page.share_password', { path: { pageId }, body: {} });
      return answer as PageShareOutput;
    },

    async newPagePassword(pageId: string): Promise<PageShareOutput> {
      const answer = await api.call('page.new_password', { path: { pageId }, body: {} });
      return answer as PageShareOutput;
    },

    async unsharePage(pageId: string): Promise<PageShareOutput> {
      const answer = await api.call('page.unshare', { path: { pageId }, body: {} });
      return answer as PageShareOutput;
    },
  };
}
