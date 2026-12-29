/**
 * What making and removing a workspace need from the workspace service, which runs on the
 * computer's side (DOR-4978). `services/workspace/workspace-writes.ts` is the one behind it.
 *
 * @module services/core/runtime-doors/workspaces/workspace-writes-port
 */
import type { EnsureWorkspaceRequest, RemoveResult, Workspace } from '@dorkos/shared/workspace';

import type { WorkspaceShown } from './workspace-write-refusals.js';

/** Who asks for a workspace, as the server proved it, and the yes they sent back. */
interface WorkspaceAsker {
  /** A proven person: shown what it brings. Anyone else waits on its card. */
  person: boolean;
  /** Raise the card even for a workspace that needs none: nobody was proven to be calling. */
  everyTime: boolean;
  /** The agent's name, for the card. */
  requestedBy?: string;
  /** The chat the agent's own token is bound to. */
  chatId?: string;
  /** A person's yes to what they were shown. */
  approvedReviewHash?: string;
  /** The token of an agent's card. */
  confirmationToken?: string;
}

/** What asking for a workspace came to. */
type WorkspaceMade =
  | { outcome: 'made'; workspace: Workspace }
  | { outcome: 'needs-review'; message: string; shown: WorkspaceShown }
  | {
      outcome: 'waiting';
      message: string;
      shown: WorkspaceShown;
      confirmationToken: string;
      reason?: string;
    }
  | { outcome: 'declined' | 'unusable-source'; message: string };

/** The workspace service, as these two actions use it. */
export interface WorkspaceWrites {
  /** Make a workspace, or answer the one that project and key already have. */
  make(asked: EnsureWorkspaceRequest, asker: WorkspaceAsker): Promise<WorkspaceMade>;
  /** The project and key of the workspace with this id, or `null`. */
  find(id: string): Promise<{ projectKey: string; key: string } | null>;
  /** Remove one. */
  remove(
    id: string,
    how: { force: boolean; unreviewedHooks: 'ask' | 'skip'; approvedRemoveHooks?: string }
  ): Promise<RemoveResult>;
}
