/**
 * Making and removing a workspace, for the capabilities that do it over HTTP
 * (`services/core/runtime-doors/workspaces`, whose port this is, DOR-4978): the
 * manager's calls, with the gate's refusals as plain outcomes.
 *
 * @module services/workspace/workspace-writes
 */
import type { EnsureWorkspaceRequest, RemoveResult } from '@dorkos/shared/workspace';

import {
  getWorkspaceManager,
  UnsafeWorkspaceSourceError,
  workspaceGateFor,
  WorkspaceApprovalPendingError,
  WorkspaceDeclinedError,
  WorkspaceNeedsReviewError,
  type WorkspaceCaller,
  type WorkspaceInspection,
} from './index.js';

/** What a new workspace brings, for the caller to show. */
function shownOf(inspection: WorkspaceInspection) {
  const { tree } = inspection;
  return {
    source: inspection.source,
    provider: inspection.provider,
    path: inspection.destination,
    reviewHash: inspection.reviewHash,
    contentHash: inspection.contentHash,
    findings: tree?.findings ?? [],
    settings: tree?.settings ?? [],
    disclosed: tree ? { ...tree.disclosed } : null,
    links: inspection.links,
    hooks: inspection.hooks,
  };
}

/** Making, finding and removing a workspace. */
export const workspaceWrites = {
  /**
   * Make a workspace, or answer the one that project and key already have.
   *
   * @param asked - Which workspace.
   * @param asker - Who asks, as the server proved it.
   */
  async make(
    asked: EnsureWorkspaceRequest,
    asker: Omit<WorkspaceCaller, 'trusted' | 'name' | 'carriesToken'> & { person: boolean }
  ) {
    const { person, ...rest } = asker;
    const name = `${asked.projectKey}/${asked.key}`;
    const gate = workspaceGateFor({ ...rest, trusted: person, name, carriesToken: true });
    try {
      const workspace = await getWorkspaceManager().ensure(asked, gate);
      return { outcome: 'made' as const, workspace };
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      if (err instanceof WorkspaceNeedsReviewError) {
        return { outcome: 'needs-review' as const, message, shown: shownOf(err.inspection) };
      }
      if (err instanceof WorkspaceApprovalPendingError) {
        return {
          outcome: 'waiting' as const,
          message,
          shown: shownOf(err.inspection),
          confirmationToken: err.token,
          ...(err.reason && { reason: err.reason }),
        };
      }
      if (err instanceof WorkspaceDeclinedError) return { outcome: 'declined' as const, message };
      if (err instanceof UnsafeWorkspaceSourceError) {
        return { outcome: 'unusable-source' as const, message };
      }
      throw err;
    }
  },

  /**
   * The workspace with this id, or `null`.
   *
   * @param id - The workspace's id.
   */
  find: (id: string) => getWorkspaceManager().get(id),

  /**
   * Remove a workspace.
   *
   * @param id - The workspace's id.
   * @param how - Whether to force it, and what to do about commands nobody reviewed.
   */
  remove: (
    id: string,
    how: { force: boolean; unreviewedHooks: 'ask' | 'skip'; approvedRemoveHooks?: string }
  ): Promise<RemoveResult> => getWorkspaceManager().remove(id, how),
};
