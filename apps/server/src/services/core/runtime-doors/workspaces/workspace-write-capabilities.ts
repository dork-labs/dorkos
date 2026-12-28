/**
 * Making a workspace (`POST /api/workspaces`) and removing one (`DELETE /api/workspaces/{id}`), as
 * the capabilities the mount serves (DOR-4978), with the answers their hand routes had.
 *
 * ## A person is shown first, and confirms what they were shown (`callerSplit`, `held-when-shown`)
 *
 * A person's plain call makes the workspace, or answers `409 needs_review` with what it brings.
 * The call that sends the review hash back runs setup commands, so it waits for "Confirm it's
 * you" (DOR-4355), by path and by id. The confirm reads the source again: a workspace that brings
 * anything else by then is not made, and answers `409` with the new list.
 *
 * ## An agent is asked about on the workspace's own card
 *
 * The card (`services/workspace/workspace-gate.ts`) is bound to the source, the folder, the
 * cloned bytes, the links and the commands, which the mount's general card can't see. A program's
 * key is on the agent's side.
 *
 * ## Removing
 *
 * Only a person's `approvedRemoveHooks` counts. From anyone else it is ignored, and commands
 * nobody reviewed are left out and listed in `skippedHooks`.
 *
 * @module services/core/runtime-doors/workspaces/workspace-write-capabilities
 */
import { z } from 'zod';
import {
  EnsureWorkspaceRequestSchema,
  WorkspaceSchema,
  type RemoveResult,
} from '@dorkos/shared/workspace';

import { defineCapability } from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/registry.js';
import {
  noSuchWorkspace,
  orWorkspaceRefusal,
  workspaceRefusal,
  WorkspaceShownSchema,
  WRITE_REFUSALS,
} from './workspace-write-refusals.js';
import type { WorkspaceWrites } from './workspace-writes-port.js';

/** What the front-door bar names, for both writes. */
const SUBJECT = 'which setup commands run here' as const;

const EnsureInputSchema = z.object({
  ...EnsureWorkspaceRequestSchema.shape,
  approvedReviewHash: z
    .string()
    .min(1)
    .optional()
    .describe('A person’s yes: the `reviewHash` the `409 needs_review` answer carried.'),
  confirmationToken: z
    .string()
    .min(1)
    .optional()
    .describe('The token an agent’s earlier `202` carried, once a person approved.'),
});

/** A new workspace that waits for a person to approve its card; nothing was made. */
const WorkspaceCardSchema = z.object({
  status: z.literal('requires_confirmation'),
  confirmationToken: z.string(),
  message: z.string(),
  workspace: WorkspaceShownSchema,
  reason: z.string().optional(),
});

/**
 * Whether the call is a person's. A call that carries a yes only a person can give runs only once
 * they confirmed it: the registry holds it first, so one that gets here without is a wiring fault.
 */
function personCalling(context: CapabilityHandlerContext, carriesYes: boolean): boolean {
  const person = context.callerSplit?.side === 'person';
  if (person && carriesYes && !context.personConfirmedIt) {
    throw new Error('Workspace commands were allowed with no confirmation.');
  }
  return person;
}

/** `workspaces.create_workspace`: make a workspace, or reuse the one already there. */
const createWorkspaceCapability = (writes: WorkspaceWrites) =>
  defineCapability({
    id: 'workspaces.create_workspace',
    title: 'Make a workspace',
    description:
      'Make a workspace (a checkout of a project kept apart for one piece of work), or answer the ' +
      'one that project and key already have. A person is shown what a new one brings (`409 ' +
      'needs_review`), then sends the same call with `approvedReviewHash` and confirms it’s them ' +
      '(`428`). An agent that copies a repository, or whose source runs setup commands, waits for ' +
      'a person to approve the card (`202 requires_confirmation`): send the same call again with ' +
      'its `confirmationToken`.',
    tier: 'act',
    area: null,
    areaNote: 'a new workspace that brings anything raises its own card, bound to what it brings',
    approvalDisplayFields: ['projectKey', 'key', 'provider', 'source'],
    input: EnsureInputSchema,
    output: z.union([WorkspaceSchema, WorkspaceCardSchema]),
    surfaces: {
      http: {
        method: 'post',
        path: '/api/workspaces',
        stability: 'stable',
        success: 201,
        successes: [201, 202],
        stepUp: { kind: 'setting', subject: SUBJECT },
      },
    },
    httpErrors: {
      400: {
        description:
          '`invalid_request`: a body that fails its checks, or a source that can’t be used.',
        ...WRITE_REFUSALS,
      },
      403: {
        description: '`declined` (a person said no), or the permission check’s refusal.',
      },
      409: {
        description:
          '`needs_review`: look at what `workspace` lists, then ask again with its `reviewHash`.',
      },
      500: { description: '`internal_error`: the workspace was not made.' },
    },
    callerSplit: { person: 'held-when-shown' },
    stepUpHold: {
      action: 'workspace.setup',
      // Without a hash the person is shown what it brings, and nothing runs.
      when: ({ approvedReviewHash }) => approvedReviewHash !== undefined,
      statement: (_deps, { confirmationToken: _unused, ...input }) => {
        const name = `${input.projectKey}/${input.key}`;
        return {
          target: name,
          input,
          reason: `Set up the workspace ${name} and run its setup commands.`,
        };
      },
    },
    invoke: (_deps, { approvedReviewHash, confirmationToken, ...asked }, context) =>
      orWorkspaceRefusal('POST /', async () => {
        const { identity, callerSplit } = context;
        const made = await writes.make(asked, {
          person: personCalling(context, approvedReviewHash !== undefined),
          everyTime: callerSplit?.asksEveryTime === true,
          ...(identity && { requestedBy: identity.displayName || identity.agentPath }),
          // Only the caller's own agent token names the chat, never the input: a worktree made for
          // the chat that token is bound to is recorded as that chat's work (DOR-5265).
          ...(identity?.chatId && { chatId: identity.chatId }),
          ...(approvedReviewHash && { approvedReviewHash }),
          ...(confirmationToken && { confirmationToken }),
        });
        switch (made.outcome) {
          case 'made':
            return made.workspace;
          case 'waiting':
            context.httpAnswer?.status(202);
            return {
              status: 'requires_confirmation' as const,
              confirmationToken: made.confirmationToken,
              message: made.message,
              workspace: made.shown,
              ...(made.reason ? { reason: made.reason } : {}),
            };
          case 'needs-review':
            throw workspaceRefusal('needs_review', made.message, { workspace: made.shown });
          case 'declined':
            throw workspaceRefusal('declined', made.message);
          case 'unusable-source':
            throw workspaceRefusal('invalid_request', made.message);
        }
      }),
  });

/**
 * A yes or no, from a query string or a JSON body: never `z.coerce.boolean`, which reads the text
 * `false` as true and would delete unsaved work.
 */
const flag = () => z.union([z.boolean(), z.enum(['true', 'false'])]).optional();
const isOn = (value: boolean | 'true' | 'false' | undefined) => value === true || value === 'true';

/** What removing did. Mirrors `RemoveResult`. */
const RemoveResultSchema = z.object({
  removed: z.boolean(),
  blocked: z.enum(['dirty', 'hooks']).optional(),
  dirty: z
    .object({
      dirty: z.boolean(),
      uncommitted: z.array(z.string()),
      untracked: z.array(z.string()),
      unpushed: z.number(),
    })
    .optional(),
  hooks: z.object({ commands: z.array(z.string()), reviewHash: z.string() }).optional(),
  skippedHooks: z.array(z.string()).optional(),
}) satisfies z.ZodType<RemoveResult>;

/** `workspaces.delete`: remove a workspace. */
const deleteWorkspaceCapability = (writes: WorkspaceWrites) =>
  defineCapability({
    id: 'workspaces.delete',
    title: 'Remove a workspace',
    description:
      'Remove a workspace. One with unsaved work stays (`removed: false`, `blocked: dirty`) unless ' +
      '`force` is `true`. A person whose workspace has removal commands nobody reviewed is shown ' +
      'them (`409 needs_review`): they send the same call with `approvedRemoveHooks` and confirm ' +
      'it’s them (`428`), or `skipRemoveHooks=true` to leave them out. For anyone else they are ' +
      'left out, and listed in `skippedHooks`.',
    tier: 'act',
    area: null,
    areaNote: 'it runs no command a person did not allow, and keeps unsaved work unless forced',
    approvalDisplayFields: ['id', 'force'],
    input: z.object({
      id: z.string().describe('The workspace’s id.'),
      force: flag().describe('Remove it even with work that was never saved to a remote.'),
      approvedRemoveHooks: z
        .string()
        .min(1)
        .optional()
        .describe('A person’s yes: the `reviewHash` the `409 needs_review` answer carried.'),
      skipRemoveHooks: flag().describe('Remove it without its removal commands.'),
    }),
    output: RemoveResultSchema,
    surfaces: {
      http: {
        method: 'delete',
        path: '/api/workspaces/{id}',
        stability: 'stable',
        stepUp: { kind: 'setting', subject: SUBJECT },
      },
    },
    httpErrors: {
      400: { description: '`invalid_request`: a query that fails its checks.', ...WRITE_REFUSALS },
      403: { description: '`outside_boundary`, or the permission check’s refusal.' },
      404: { description: '`not_found`: no workspace has that id.' },
      409: {
        description:
          '`needs_review`: look at `commands`, then ask again with `approvedRemoveHooks` set to ' +
          '`reviewHash`, or with `skipRemoveHooks=true`.',
      },
      500: { description: '`internal_error`: the workspace was not removed.' },
    },
    callerSplit: { person: 'held-when-shown' },
    stepUpHold: {
      action: 'workspace.setup',
      when: ({ approvedRemoveHooks }) => approvedRemoveHooks !== undefined,
      statement: (_deps, { id, force, approvedRemoveHooks }) =>
        orWorkspaceRefusal('DELETE /:id', async () => {
          const workspace = await writes.find(id);
          if (!workspace) throw noSuchWorkspace();
          const name = `${workspace.projectKey}/${workspace.key}`;
          return {
            target: name,
            input: { id, force: isOn(force), approvedRemoveHooks },
            reason: `Remove the workspace ${name} and run its removal commands.`,
          };
        }),
    },
    invoke: (_deps, { id, force, approvedRemoveHooks, skipRemoveHooks }, context) =>
      orWorkspaceRefusal('DELETE /:id', async () => {
        const person = personCalling(context, approvedRemoveHooks !== undefined);
        const result = await writes.remove(id, {
          force: isOn(force),
          unreviewedHooks: person && !isOn(skipRemoveHooks) ? 'ask' : 'skip',
          ...(person && approvedRemoveHooks && { approvedRemoveHooks }),
        });
        if (result.blocked === 'hooks') {
          // Made before DorkOS recorded removal commands, and its source declares some now.
          throw workspaceRefusal(
            'needs_review',
            'Look at its removal commands, then send approvedRemoveHooks with the review hash, ' +
              'or skipRemoveHooks=true.',
            result.hooks
          );
        }
        // Only a workspace that isn't there is a 404. One kept for its unsaved work is an answer
        // (`blocked: 'dirty'`), so the app can ask about forcing it.
        if (!result.removed && !result.blocked) throw noSuchWorkspace();
        return result;
      }),
  });

/**
 * Making and removing a workspace, beside the reads in `services/workspace`.
 *
 * @param writes - The workspace service behind them.
 */
export const workspaceWriteCapabilities = (writes: WorkspaceWrites) => [
  createWorkspaceCapability(writes),
  deleteWorkspaceCapability(writes),
];
