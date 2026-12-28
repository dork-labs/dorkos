/**
 * Shape Transport methods factory (DOR-355).
 *
 * Wraps the `/api/shapes/*` HTTP API. Every call goes through the generated API
 * client (DOR-5473) and encodes the shape name.
 *
 * @module shared/lib/transport/shape-methods
 */
import type {
  InstalledShapeSummary,
  ApplyShapeResult,
  ForkShapeResult,
} from '@dorkos/shared/marketplace-schemas';
import type { ForkShapeRequest } from '@dorkos/shared/schemas';
import { createTransportApiClient } from './api-client';
import { LIST_PAGE_LIMIT, readAllPages } from '../read-all-pages';

/** Create all Shape methods bound to a base URL. */
export function createShapeMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    // The list comes in pages, A to Z (DOR-4982); the switcher shows it whole.
    // The document also lists the capability mount's 202 approval answer, which the
    // window's `fetch` waits through; the cast keeps the page's type (DOR-4978).
    async listShapes(): Promise<InstalledShapeSummary[]> {
      type Page = { shapes: InstalledShapeSummary[]; nextCursor: string | null };
      const read = async (cursor?: string) =>
        (await api.call('shapes.list', {
          query: { limit: LIST_PAGE_LIMIT, ...(cursor && { cursor }) },
        })) as Page;
      return (await readAllPages(read, (page) => page.shapes, '/shapes')).rows;
    },

    // On the capability mount too, so its answer takes the same cast.
    async applyShape(name: string): Promise<ApplyShapeResult> {
      return (await api.call('shapes.apply', { path: { name } })) as ApplyShapeResult;
    },

    // On the capability mount too, so its answer takes the same cast.
    async forkShape(name: string, request: ForkShapeRequest = {}): Promise<ForkShapeResult> {
      return (await api.call('shapes.fork', { path: { name }, body: request })) as ForkShapeResult;
    },
  };
}
