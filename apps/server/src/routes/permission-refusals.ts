/**
 * The problem code and fixed sentence for each refusal of the permission service, on every door
 * a person changes permissions through: the permission hand routes (`routes/permissions.ts`), the
 * approval grant route, and the permission writes on the capability mount
 * (`services/core/permissions/doors/permission-write-capabilities.ts`), whose handler refuses with the
 * tool code `PERMISSIONS_<code>`. The service's own sentences name the caller's input, so they
 * stay with the MCP tools and the log.
 *
 * @module routes/permission-refusals
 */
import { UndoConflictResponseSchema } from '@dorkos/shared/permissions';
import type { ProblemCode } from '@dorkos/shared/problem';

import { NETWORK_RAISE_REFUSAL } from '../services/core/auth/sessions/network-raise-guard.js';
import type { PermissionErrorCode } from '../services/core/permissions/index.js';

/** One refusal's problem code and fixed sentence. */
interface PermissionProblem {
  readonly code: ProblemCode;
  readonly detail: string;
}

/** The problem code and fixed sentence for each refusal of the permission service. */
export const PERMISSION_PROBLEM: Readonly<Record<PermissionErrorCode, PermissionProblem>> = {
  UNKNOWN_AREA: { code: 'invalid_request', detail: 'There’s no permission area by that name.' },
  INVALID_STATE: { code: 'invalid_request', detail: 'Choose Allowed, Ask or Blocked.' },
  FLOOR_NEVER_ALLOWED: {
    code: 'invalid_request',
    detail: 'Safety limits and Reach & secrets are never Allowed. Choose Ask or Blocked.',
  },
  UNKNOWN_ACTION: { code: 'invalid_request', detail: 'There’s no action by that name.' },
  ACTION_HAS_NO_AREA: {
    code: 'invalid_request',
    detail: 'That action is always allowed, so it has no permission to set.',
  },
  ALWAYS_ASKS: {
    code: 'invalid_request',
    detail: 'That action always shows its changes first. Choose Ask or Blocked.',
  },
  INVALID_STOP: { code: 'invalid_request', detail: 'That isn’t a Files & commands stop.' },
  UNKNOWN_AGENT: { code: 'agent_not_found', detail: 'No agent with that id.' },
  UNKNOWN_EVENT: { code: 'not_found', detail: 'That change isn’t in the history.' },
  NOT_UNDOABLE: {
    code: 'conflict',
    detail: 'This change can’t be undone. Change the setting instead.',
  },
  PERMISSIONS_CHANGED: {
    code: 'precondition_failed',
    detail: 'Permissions changed while you were choosing. Look again, then choose.',
  },
  // With `conflicts`: what changed since, so the person can set it back anyway.
  UNDO_CONFLICT: {
    code: 'precondition_failed',
    detail: 'This has changed since. Set it back anyway?',
  },
  UNKNOWN_TRUSTED_SOURCE: { code: 'not_found', detail: 'That source isn’t on the trusted list.' },
  TRUSTED_SOURCE_NEVER_MATCHES: {
    code: 'invalid_request',
    detail: 'A path only narrows github.com, gitlab.com or bitbucket.org. Trust the host instead.',
  },
  TRUSTED_SOURCE_BAD_SCOPE: {
    code: 'invalid_request',
    detail: 'Only a Linear team, GitHub repo or Slack channel narrows an account. Check it.',
  },
  MCP_SERVER_UNBOUND: {
    code: 'invalid_request',
    detail: 'Pick that MCP server again. It changed or stopped since the list loaded.',
  },
  TOO_MANY_TRUSTED_SOURCES: {
    code: 'conflict',
    detail: 'The trusted list is full. Remove a source first.',
  },
  OWNER_MADE_LOCKED: {
    code: 'conflict',
    detail: 'DorkBot is DorkOS’s own agent, so it always counts as yours.',
  },
  OWNER_MADE_UNAVAILABLE: {
    code: 'temporarily_unavailable',
    detail: 'Which agents you made can’t be saved right now. Try again soon.',
  },
};

/** What an Undo's refusal carries beside its sentence: what changed since. */
const UndoConflicts = UndoConflictResponseSchema.pick({ conflicts: true });

/**
 * The refusals of the mounted permission writes, by tool code, as the mount's refusal table takes
 * them (`capability-refusals.ts`): each the code and sentence its hand route sent, an Undo's
 * `conflicts` read through its schema, so nothing else of the refusal is sent, and a raise from
 * the network in the hand routes' own sentence.
 */
export const PERMISSION_TOOL_REFUSALS = Object.fromEntries([
  [
    'PERMISSIONS_NOT_FROM_NETWORK',
    { code: 'not_from_network' as const, detail: NETWORK_RAISE_REFUSAL },
  ],
  ...(Object.entries(PERMISSION_PROBLEM) as [PermissionErrorCode, PermissionProblem][]).map(
    ([code, { code: problem, detail }]) => [
      `PERMISSIONS_${code}`,
      {
        code: problem,
        detail,
        ...(code === 'UNDO_CONFLICT'
          ? {
              extensions: (payload: unknown) => {
                const read = UndoConflicts.safeParse(payload);
                return read.success ? read.data : undefined;
              },
            }
          : {}),
      },
    ]
  ),
]);
