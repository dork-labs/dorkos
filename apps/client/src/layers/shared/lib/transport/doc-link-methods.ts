/**
 * The docs in one space, for wiki links (DOR-2982), through the generated API
 * client (DOR-5473).
 *
 * @module shared/lib/transport/doc-link-methods
 */
import type { DocIndex, DocResolve } from '@dorkos/shared/doc-links';
import { createTransportApiClient } from './api-client';

/** Create the doc-link methods bound to a base URL. */
export function createDocLinkMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    // Capability reads: the generated result also names the approval answer, which a read never gives.
    async getDocIndex(cwd: string): Promise<DocIndex> {
      return (await api.call('documents.list_docs', { query: { cwd } })) as DocIndex;
    },

    async resolveDocLink(cwd: string, target: string, from: string | null): Promise<DocResolve> {
      return (await api.call('documents.find_doc', {
        query: { cwd, target, ...(from ? { from } : {}) },
      })) as DocResolve;
    },
  };
}
