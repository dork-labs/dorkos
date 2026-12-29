/**
 * `connectors.cancel_held_action`: cancel another agent's irreversible action
 * in a connected app while it waits out its cancel window (spec
 * `trusted-by-default-flip` §5.6, DOR-2739).
 *
 * Any agent may cancel, as a tool or on `DELETE /api/connectors/holds/{holdId}`, and so may a
 * person there (the Cancel button on its notification), except the agent that asked for the
 * action: it is refused whether it names itself by identity or by its chat. An API key may by
 * its level. One that has to wait for a person's yes shows them the action, its app and the agent
 * that asked (`held-action-label.ts`).
 *
 * @module services/connectors/execution/hold-capabilities
 */
import { z } from 'zod';
import { CancelHeldActionResponseSchema } from '@dorkos/shared/connector-hold-schemas';
import { type CapabilityHandlerContext } from '../../core/capabilities/index.js';
import {
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { CapabilityToolError } from '../../core/capabilities/mcp-envelope.js';
import { WRITE_NOT_FROM_NETWORK } from '../resources/owner-refusals.js';
import { orUnknownHttpFailure } from '../unknown-failure.js';
import type {
  CancelHoldResult,
  DestructiveHoldService,
  HoldCanceller,
} from './destructive-hold.js';
import { heldActionLabel } from './held-action-label.js';

/** The hold service from the connector deps, or a tool error when it is not running. */
function requireHolds(deps: CapabilityDeps): DestructiveHoldService {
  const holds = deps.connectorExecutionDeps?.holds;
  if (!holds) {
    throw new CapabilityToolError({
      error: 'No action is waiting to run right now.',
      code: 'HOLD_NOT_FOUND',
    });
  }
  return holds;
}

/**
 * Whether an API key or another peer's credential is calling, not a person or an agent.
 *
 * @param context - The handler context.
 */
function isProgram(context: CapabilityHandlerContext): boolean {
  return context.caller?.kind === 'program' || context.caller?.kind === 'peer';
}

/**
 * Every chat a call was verified to come from: the one its surface set, its runtime principal's,
 * and the one its agent token was minted for. They are the three `callerChatOf` compares. They can
 * differ, so each one counts.
 *
 * @param context - The handler context.
 */
function chatsOf(context: CapabilityHandlerContext): { chats?: readonly string[] } {
  const claims = context.serverPrincipal?.claims;
  const principalChat = claims?.kind === 'runtime' ? claims.canonicalSessionId : undefined;
  const named = [context.sessionId, principalChat, context.identity?.chatId];
  const chats = [...new Set(named.filter((chat): chat is string => Boolean(chat)))];
  return chats.length > 0 ? { chats } : {};
}

/**
 * Who is cancelling, from what the surface verified about the caller.
 *
 * @param context - The handler context.
 * @returns The canceller.
 */
export function cancellerOf(context: CapabilityHandlerContext): HoldCanceller {
  if (context.trusted) return { kind: 'person' };
  if (context.identity) {
    return {
      kind: 'agent',
      agentPath: context.identity.agentPath,
      name: context.identity.displayName || 'Another agent',
      ...chatsOf(context),
    };
  }
  // Only a caller the door named as the person is one. Anyone else, a call it could not name
  // included, is never said to be them.
  if (context.caller?.kind === 'person') return { kind: 'person' };
  return { kind: 'unidentified', ...chatsOf(context) };
}

/** The sentence a refused cancel answers with, by why. */
const CANCEL_REFUSALS: Record<Exclude<CancelHoldResult, { ok: true }>['code'], string> = {
  HOLD_NOT_FOUND:
    'No action is waiting under that id. It already ran, was already cancelled, or DorkOS restarted.',
  HOLD_REQUESTER: 'The agent that asked for this action cannot cancel it. Anyone else can.',
};

/** A key's call from the network runs nothing, here as on every other write. */
const notFromNetwork = () =>
  new CapabilityToolError({ error: WRITE_NOT_FROM_NETWORK.detail, code: 'NOT_FROM_NETWORK' });

/** Cancel a held connected-app action before it runs. */
export const cancelHeldAction = defineCapability({
  id: 'connectors.cancel_held_action',
  title: 'Cancel an action waiting to run in a connected app',
  description:
    "Cancel another agent's high-risk action in a connected app while it waits to run. " +
    'Such an action waits 60 seconds after it is asked for, and everyone is told. Its holdId is ' +
    'the resourceId of its connector.destructive_held event in the Activity log. A cancelled action ' +
    'does not run. The agent that asked for an action cannot cancel its own. This cannot undo ' +
    'an action that already ran.',
  tier: 'act',
  area: null,
  areaNote: 'cancelling only stops an action; it never does one',
  input: z
    .object({
      holdId: z
        .string()
        .min(1)
        .describe('The waiting action: its connector.destructive_held resourceId.'),
    })
    .strict(),
  output: CancelHeldActionResponseSchema,
  approvalDisplayFields: ['holdId'],
  approvalSubject: { field: 'holdId', kind: 'held_action' },
  // A yes is to stopping this one action, so the card names it, its app and who asked.
  describeApprovalSubject: async (deps, { holdId }) => {
    const held = deps.connectorExecutionDeps?.holds?.cancellable(holdId);
    return held && { label: heldActionLabel(held), id: holdId };
  },
  // With nothing waiting there is nothing to say yes to: the caller hears so, and no card is
  // raised. Only a key is ever asked for here, so only a key is answered this early.
  refuseEarly: async (deps, { holdId }, context) => {
    if (!context.keyWrites) return;
    if (context.request?.fromNetwork) throw notFromNetwork();
    if (!requireHolds(deps).cancellable(holdId)) {
      throw new CapabilityToolError({
        error: CANCEL_REFUSALS.HOLD_NOT_FOUND,
        code: 'HOLD_NOT_FOUND',
      });
    }
  },
  // From the network too, by its path alone (`NETWORK_BY_PATH_ONLY`): cancelling only stops an action.
  network: 'lowers-power',
  httpErrors: {
    403: {
      description:
        '`forbidden`: the caller is the agent that asked for the action. `not_from_network`: an ' +
        'API key called from another device.',
      says: {
        NOT_FROM_NETWORK: WRITE_NOT_FROM_NETWORK,
        HOLD_REQUESTER: {
          code: 'forbidden',
          detail: 'The agent that asked for this can’t cancel it. Anyone else can.',
        },
      },
    },
    404: {
      description:
        '`hold_not_waiting`: no action is waiting under that id. It already ran, was cancelled, ' +
        'or DorkOS restarted.',
      says: {
        HOLD_NOT_FOUND: {
          code: 'hold_not_waiting',
          detail: 'Nothing is waiting under that id. It ran, was cancelled, or DorkOS restarted.',
        },
      },
    },
  },
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/connectors/holds/{holdId}',
      precheck: 'connector-store',
      stability: 'stable',
    },
    mcp: { toolName: 'connectors_cancel_held_action', servers: ['in-session', 'external'] },
  },
  invoke: async (deps, input, context) => {
    if (context.request?.fromNetwork && isProgram(context)) throw notFromNetwork();
    const result = await orUnknownHttpFailure('connectors.cancel_held_action', context, () =>
      requireHolds(deps).cancel(input.holdId, cancellerOf(context), deps.chatTurnDeps?.resolveChat)
    );
    if (!result.ok) {
      throw new CapabilityToolError({ error: CANCEL_REFUSALS[result.code], code: result.code });
    }
    return { status: 'cancelled' as const, holdId: input.holdId };
  },
});

/**
 * The held-action domain. Apart from `connectorExecutionDomain` on purpose:
 * that domain's verbs are reachable only from the authenticated connector
 * server, while cancelling is offered on both ordinary MCP servers, so any
 * agent (not only one with connected-app access) can stop another's action.
 * Composed on every server: with no connected apps, nothing is waiting under any id.
 */
export const connectorHoldDomain: CapabilityDomain = {
  name: 'connectors',
  capabilities: [cancelHeldAction],
};
