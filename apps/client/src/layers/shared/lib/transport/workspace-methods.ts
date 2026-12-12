/**
 * Workspace Transport methods factory (HTTP adapter) — isolated checkouts
 * (DOR-84, DOR-1056). Talks to the `/api/workspaces/*` routes.
 *
 * Read-only by design: the app shows the checkouts that exist and never creates,
 * pins, or deletes one. Provisioning stays an HTTP API that tools and scripts
 * call directly, so a stray click in the UI can never destroy a working tree.
 *
 * @module shared/lib/transport/workspace-methods
 */
import type { Workspace, WorktreeScanResult } from '@dorkos/shared/workspace';
import { createTransportApiClient } from './api-client';
import { LIST_PAGE_LIMIT, readAllPages } from '../read-all-pages';

/** Create the workspace methods bound to a base URL. */
export function createWorkspaceMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    // The checkouts come in pages, in the scan's order (DOR-4982); the page shows
    // them whole. The document also lists the capability mount's 202 approval
    // answer, which a person's own read never gets; the cast keeps today's type.
    async scanWorktrees(): Promise<WorktreeScanResult> {
      const read = async (cursor?: string) =>
        (await api.call('workspaces.scan', {
          query: { limit: LIST_PAGE_LIMIT, ...(cursor && { cursor }) },
        })) as WorktreeScanResult & { nextCursor: string | null };
      const { first, rows } = await readAllPages(read, (page) => page.worktrees, '/workspaces');
      return { root: first.root, worktrees: rows, warnings: first.warnings };
    },

    // A read on the capability mount (DOR-4978), which never waits on an approval; the
    // document reads `owner` as optional (it has a default). The cast keeps today's type.
    async resolveWorkspace(absPath: string): Promise<Workspace | null> {
      const answer = await api.call('workspaces.lookup', { query: { path: absPath } });
      return (answer as { workspace: Workspace | null }).workspace;
    },
  };
}
