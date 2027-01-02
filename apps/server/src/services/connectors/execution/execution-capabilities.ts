/** Exact connector execution capabilities projected only by the internal runtime server. */
import { z } from 'zod';
import {
  ConnectionIdSchema,
  ConnectorAgentConnectionRequestInputSchema,
  ConnectorAgentRequestStatusSchema,
  ConnectorExecutionResponseSchema,
  ConnectorExecutionTargetSchema,
} from '@dorkos/shared/connector-schemas';
import {
  type CapabilityHandlerContext,
  type CapabilityInvocationContext,
  type CapabilityPreflightResult,
} from '../../core/capabilities/index.js';
import {
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { CapabilityToolError } from '../../core/capabilities/mcp-envelope.js';
import { isServerPrincipal } from '../principal/server-principal.js';
import type { ServerPrincipalProof } from '../../core/connections-lease/index.js';
import { SERVICE_CATALOG_TOOL_NAME } from '@dorkos/shared/connections-lease';
import type { AgentAllowanceTool } from '@dorkos/shared/connector-agent-allowance-schemas';
import {
  ConnectorAccessQueryError,
  type ConnectorAccessQueryService,
} from './access-query-service.js';
import type { ConnectorExecutionAuthorizationService } from './authorization-service.js';
import type { ConnectorExecutionBroker } from './execution-broker.js';
import type { LinearQueryAuthorization } from './linear-query/linear-query-authorization.js';
import {
  linearQueryCapabilitySpec,
  type LinearQueryAuditPort,
} from './linear-query/linear-query-capability.js';
import type { DestructiveHoldService } from './destructive-hold.js';
import type { ReadScopeProver } from './read-scope/read-scope-proof.js';
import { appRowWindowFor, rowsLetItRun } from './app-rows/app-row-window.js';
import { allowanceMayRunUnasked, cancelWindowFor } from './destructive-hold-window.js';
import {
  preflightWithAllowance,
  type AllowancePreflightDeps,
} from '../access/allowance-preflight.js';
import { runTeamWrite } from '../access/team-writes/team-write-run.js';
import { outsideWordsNote } from '../../core/untrusted-text/marked-turn-copy.js';
import { markCallerTurnOutsider } from '../../core/capabilities/mark-caller-turn.js';
import type { HeldActionOutcome } from '../../notifications/connector-hold-notifications.js';
import { CONNECTOR_REQUEST_LIVE_HOLD_MS } from '@dorkos/shared/constants';
import type { ConnectorRuntimeExecutionCapabilityId } from '../runtime-capability-scope.js';
import { outsideLevelsListNote } from '../access/level-gap-lines.js';
import {
  ConnectorAgentRequestError,
  type ConnectorAgentRequestService,
} from '../agent-request-service.js';
import { ACCESS_CHANGE_CAPABILITIES } from '../access/access-change-capabilities.js';
import {
  AgentConnectionsResponseSchema,
  AgentOperationsResponseSchema,
  withConnectionSpending,
  withOperationSpending,
} from '../spending/spend-tool-fields.js';
import { isOneWord, structuralSchema } from './operations-list/structural-schema.js';
import { withheldActionsNote } from './withheld-actions.js';

/** Service handles required by the connector execution capability domain. */
export interface ConnectorExecutionCapabilityDeps {
  /** Live owner, agent, grant, account, revision, and argument authorization. */
  readonly authorization: ConnectorExecutionAuthorizationService;
  /** DorkOS-owned provider dispatch, retry, and usage evidence. */
  readonly broker: ConnectorExecutionBroker;
  /**
   * A checked read-only Linear query's authorization (DOR-5645): only the agent-shell read door
   * reaches it. Absent, the query refuses as unavailable.
   */
  readonly linearQuery?: {
    readonly authorization: LinearQueryAuthorization;
    /** Writes each query's one audit row (wired at startup to the audit trail). */
    readonly audit: LinearQueryAuditPort;
  };
  /** Principal-bound, canonical grant discovery. */
  readonly access: ConnectorAccessQueryService;
  /** Durable, owner-reviewed service requests for the authenticated runtime. */
  readonly requests?: Pick<
    ConnectorAgentRequestService,
    'open' | 'getForRuntime' | 'waitForResolution'
  >;
  /**
   * The cancel window an eligible destructive call waits out instead of an
   * approval card. Absent, every destructive call keeps the card.
   */
  readonly holds?: DestructiveHoldService;
  /**
   * Proves the place inside the account a read came from, in the same call (`read-scope/`), for a
   * trusted source narrowed to it. Absent, no read proves one.
   */
  readonly readScope?: ReadScopeProver;
  /**
   * The note on one agent's list of actions for one account (DOR-4678): what
   * no level includes, named for this app, and any lowering by the one-time
   * write upgrade. Absent, lists carry the note that names no level.
   */
  readonly operationsNote?: (agentId: string, connectionId: string, toolkit: string) => string;
  /**
   * What a write's or destructive call's preflight reads an agent's allowance through: the database
   * and who started the chat's chain (DOR-5645, `access/allowance-preflight.ts`), and whether the
   * allowance lets one archive run with no card or cancel window. Absent, every call asks.
   */
  readonly allowance?: Pick<AllowancePreflightDeps, 'db' | 'origin'> & {
    /** The allowance rule for one destructive call, on its preflight (`should-ask.ts`). */
    readonly archiveAllowed?: (
      preflight: CapabilityPreflightResult,
      identity?: { agentPath: string; displayName?: string }
    ) => boolean;
  };
}

function requireRequestService(deps: ConnectorExecutionCapabilityDeps) {
  if (!deps.requests) {
    throw new CapabilityToolError({
      error: 'Service requests are unavailable while agent identity is offline.',
      code: 'CONNECTOR_REQUEST_UNAVAILABLE',
    });
  }
  return deps.requests;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Exact connector execution services used only by the internal runtime projection. */
    connectorExecutionDeps?: ConnectorExecutionCapabilityDeps;
  }
}

function requireExecutionDeps(deps: CapabilityDeps): ConnectorExecutionCapabilityDeps {
  if (!deps.connectorExecutionDeps) {
    throw new Error('Connector execution capability requires connectorExecutionDeps.');
  }
  return deps.connectorExecutionDeps;
}

function requirePrincipal(context: CapabilityInvocationContext | CapabilityHandlerContext) {
  if (!context.serverPrincipal) {
    throw new CapabilityToolError({
      error: 'DorkOS couldn’t tell who is asking, so it didn’t do this.',
      code: 'CONNECTOR_PRINCIPAL_REQUIRED',
    });
  }
  return context.serverPrincipal;
}

function requireRuntimePrincipal(
  context: CapabilityInvocationContext | CapabilityHandlerContext
): ServerPrincipalProof & { claims: Extract<ServerPrincipalProof['claims'], { kind: 'runtime' }> } {
  const principal = requirePrincipal(context);
  if (!isServerPrincipal(principal) || principal.claims.kind !== 'runtime') {
    throw new CapabilityToolError({
      error:
        'DorkOS couldn’t tell which agent in which chat is asking, so it can’t list connected apps here.',
      code: 'CONNECTOR_PRINCIPAL_REQUIRED',
    });
  }
  return principal as ServerPrincipalProof & {
    claims: Extract<ServerPrincipalProof['claims'], { kind: 'runtime' }>;
  };
}

function accessError(error: unknown): never {
  if (error instanceof ConnectorAccessQueryError) {
    throw new CapabilityToolError({
      error: error.message,
      code:
        error.code === 'connection_not_found'
          ? 'CONNECTOR_TARGET_NOT_FOUND'
          : error.code === 'runtime_authority_expired'
            ? 'CONNECTOR_PRINCIPAL_REQUIRED'
            : 'CONNECTOR_ACCESS_DENIED',
    });
  }
  throw error;
}

function requestError(error: unknown): never {
  if (error instanceof ConnectorAgentRequestError) {
    throw new CapabilityToolError({
      error: error.message,
      code:
        error.code === 'request_not_found'
          ? 'CONNECTOR_REQUEST_NOT_FOUND'
          : error.code === 'authority_expired' || error.code === 'principal_required'
            ? 'CONNECTOR_PRINCIPAL_REQUIRED'
            : 'CONNECTOR_REQUEST_REFUSED',
    });
  }
  throw error;
}

const ConnectorGrantedOperationsInputSchema = z
  .object({ connectionId: ConnectionIdSchema })
  .strict();

/**
 * Each classification's title in plain words, as the approval card, Activity
 * and notifications show it. The card names the exact action, app and account
 * on top of this (DOR-2504); the title is what surfaces with no room for that
 * still say.
 */
const EXECUTION_TITLES = {
  read: 'Read from a connected app',
  write: 'Change something in a connected app',
  // The service marks sending, sharing and unsorted actions destructive too, so
  // the title promises only that it needs more care.
  destructive: 'Take a high-risk action in a connected app',
} as const;

/**
 * What a write or destructive call's agent is told about outside words (DOR-3683). It names only
 * what marks a turn in this boot (`marked-turn-copy.ts`, DOR-3858), so it promises nothing more.
 */
export const OUTSIDE_WORDS_ASK = outsideWordsNote();

/** What every run tool says about money (DOR-4204 PR 2, spec §5.1). */
const PAID_ACTIONS_ASK = 'Paid actions ask a person first unless a monthly limit covers them.';

function executionCapability(
  id: ConnectorRuntimeExecutionCapabilityId,
  classification: 'read' | 'write' | 'destructive'
) {
  const tier =
    classification === 'read'
      ? ('observe' as const)
      : classification === 'write'
        ? ('act' as const)
        : ('destructive' as const);
  return defineCapability({
    id,
    title: EXECUTION_TITLES[classification],
    description:
      `Execute one exact ${classification} operation revision against one already granted ` +
      'connected account. Use only the account and revision ids listed for this agent. ' +
      PAID_ACTIONS_ASK +
      (classification === 'read' ? '' : OUTSIDE_WORDS_ASK),
    tier,
    area: null,
    areaNote: 'connected accounts have their own grant model',
    input: ConnectorExecutionTargetSchema,
    output: ConnectorExecutionResponseSchema,
    // The card and summary name the app, account, action and arguments from
    // the preflight's `approvalServiceAction`; these ids are what a card would
    // show only if that were ever missing.
    ...(classification === 'destructive'
      ? { approvalDisplayFields: ['connectionId', 'operationRevisionId'] }
      : {}),
    // No declared surface: the authenticated connector loopback registers this id
    // from CONNECTOR_RUNTIME_CAPABILITY_IDS instead.
    surfaces: {},
    preflight: async (deps, input, context) => {
      const executionDeps = requireExecutionDeps(deps);
      const principal = requirePrincipal(context);
      const agent = context.connectorAgentId;
      // A write or destructive call also reads what an agent's allowance is decided on (DOR-5645).
      if (classification !== 'read' && executionDeps.allowance) {
        const { authorization, broker, allowance } = executionDeps;
        const reads = { authorization, broker, db: allowance.db, origin: allowance.origin };
        return preflightWithAllowance(reads, id as AgentAllowanceTool, input, principal, agent);
      }
      return executionDeps.authorization.preflight({
        capabilityId: id,
        target: input,
        principal,
        ...(agent ? { requestedAgentId: agent } : {}),
      });
    },
    // Only the destructive class waits out a cancel window; see
    // `destructive-hold-window.ts` for who is held and who keeps the card.
    ...(classification === 'destructive'
      ? {
          cancelWindow: async (
            deps: CapabilityDeps,
            _input: unknown,
            context: CapabilityInvocationContext,
            preflight: CapabilityPreflightResult
          ) => {
            const { allowance, holds } = requireExecutionDeps(deps);
            const byRows = await appRowWindowFor(holds, context, preflight);
            if (byRows !== 'today') return byRows === 'gate' ? undefined : byRows;
            // An archive a person's yes covers runs now, uncarded, where the window would let it.
            const allowed = allowance?.archiveAllowed;
            const mayRun = allowed !== undefined && (await allowanceMayRunUnasked(context));
            if (mayRun && allowed(preflight, context.identity)) {
              const authorityBindingDigest = preflight.authorityBinding.approvalScope.digest;
              return async () => ({ via: 'allowance' as const, authorityBindingDigest });
            }
            return cancelWindowFor(holds, context, preflight, undefined, () =>
              rowsLetItRun(context, preflight)
            );
          },
        }
      : {}),
    invoke: async (deps, input, context) => {
      if (!context.preflight) {
        throw new Error(`Connector execution capability ${id} ran without registry preflight.`);
      }
      const executionDeps = requireExecutionDeps(deps);
      // The connection the preflight verified, never the one the arguments name (DOR-4794).
      const { connectionId } = context.preflight.authorityBinding.approvalScope;
      const held = context.approval?.via === 'hold' ? context.approval.holdId : undefined;
      let outcome: HeldActionOutcome = 'not_sent';
      try {
        const request = {
          capabilityId: id,
          target: input,
          principal: requirePrincipal(context),
          authorityBinding: context.preflight.authorityBinding,
          ...(context.approval ? { approval: context.approval } : {}),
          ...(context.connectorAgentId ? { requestedAgentId: context.connectorAgentId } : {}),
          surface: context.connectorSurface ?? 'mcp',
          signal: context.signal ?? new AbortController().signal,
        };
        const response = await runTeamWrite(context, request, executionDeps.broker);
        outcome = response.result.status;
        return response;
      } finally {
        // A held action's waiting row is replaced by how it came out.
        if (held) executionDeps.holds?.recordOutcome(held, outcome);
        // Every read hands the turn someone else's text, whatever came back (DOR-3969). The mark
        // names the account, so a write back to it alone can skip the ask (DOR-4794).
        // A write's answer is that app's text too (DOR-5646): the connection the preflight
        // verified, never the one the arguments name. A destructive call keeps its generic mark.
        // A read that succeeded names the place it was proven to come from (`read-scope/`).
        if (classification !== 'destructive') {
          const scope =
            classification === 'read' && outcome === 'success'
              ? await executionDeps.readScope?.({
                  target: input,
                  principal: requirePrincipal(context),
                  connectionId,
                  ...(context.connectorAgentId
                    ? { requestedAgentId: context.connectorAgentId }
                    : {}),
                })
              : undefined;
          markCallerTurnOutsider(context, {
            kind: 'connector',
            connectionId,
            tool: id,
            ...(scope ? { scope } : {}),
          });
        }
      }
    },
  });
}

const listGrantedConnections = defineCapability({
  id: 'connectors.list_granted_connections',
  title: 'List granted connections',
  description:
    'List only the connected accounts you can use right now in this chat turn. ' +
    'Accounts granted to you that cannot be used right now (paused, signed out, waiting on a ' +
    'review, turned off for this chat, or reached through a way that is down or cannot run ' +
    'actions) are listed under unavailable, each with a reason and a note on what the person ' +
    'must do. Do not request access to an account listed there.',
  tier: 'observe',
  area: null,
  areaNote: 'connected accounts have their own grant model',
  input: z.object({}).strict(),
  output: AgentConnectionsResponseSchema,
  surfaces: {},
  invoke: async (deps, _input, context) => {
    const connectorDeps = requireExecutionDeps(deps);
    const principal = requireRuntimePrincipal(context);
    connectorDeps.authorization.assertAvailable();
    try {
      return withConnectionSpending(await connectorDeps.access.listRuntimeConnections(principal));
    } catch (error) {
      return accessError(error);
    }
  },
});

const listGrantedOperations = defineCapability({
  id: 'connectors.list_granted_operations',
  title: 'List granted operations',
  description:
    'List exact immutable operation revisions and input schemas granted for one listed connected account. ' +
    'Actions no access level includes, such as trashing or deleting, need the person to give ' +
    'them to you as exact actions. The note says how to ask.',
  tier: 'observe',
  area: null,
  areaNote: 'connected accounts have their own grant model',
  input: ConnectorGrantedOperationsInputSchema,
  output: AgentOperationsResponseSchema,
  surfaces: {},
  invoke: async (deps, input, context) => {
    const connectorDeps = requireExecutionDeps(deps);
    const principal = requireRuntimePrincipal(context);
    connectorDeps.authorization.assertAvailable();
    try {
      const listed = structuralOperations(
        context,
        input.connectionId,
        withOperationSpending(
          await connectorDeps.access.listRuntimeOperations(principal, input.connectionId)
        )
      );
      // The first action names the app; a list left empty by withheld actions has no note.
      const toolkit = listed.operations[0]?.toolkit;
      if (!toolkit) return listed;
      const note =
        connectorDeps.operationsNote?.(principal.claims.agentId, input.connectionId, toolkit) ??
        outsideLevelsListNote(toolkit, false);
      const safeSteps = withheldActionsNote(listed.operations);
      return { ...listed, note: safeSteps ? `${safeSteps} ${note}` : note };
    } catch (error) {
      // DorkOS's own error text: never marks (fewer-asks §6).
      return accessError(error);
    }
  },
});

/**
 * The operations list with each input schema reduced to its structure (Security's condition,
 * fewer-asks §6), so a publisher's descriptions never reach the agent. A name or enum value that
 * could still carry words marks the turn with the connection's own source when the access check
 * answered for the connection asked about, and a generic one otherwise.
 */
function structuralOperations(
  context: Parameters<typeof markCallerTurnOutsider>[0],
  asked: string,
  listed: AgentOperations
): AgentOperations {
  let odd = false;
  // Rebuilt from named fields, so a field the access query adds later never passes unclassed.
  const operations = listed.operations.map((operation) => {
    const reduced = structuralSchema(operation.inputSchema);
    odd ||=
      reduced.odd ||
      !isOneWord(operation.operationSlug) ||
      !isOneWord(operation.toolkit) ||
      !isOneWord(operation.toolkitVersion);
    return {
      operationRevisionId: operation.operationRevisionId,
      toolkit: operation.toolkit,
      operationSlug: operation.operationSlug,
      toolkitVersion: operation.toolkitVersion,
      capabilityClassification: operation.capabilityClassification,
      retryPolicy: operation.retryPolicy,
      inputSchema: reduced.schema,
      spendsMoney: operation.spendsMoney,
      pricePerRun: operation.pricePerRun,
    };
  });
  if (odd) {
    const tool = 'connectors.list_granted_operations';
    const toolkit = operations[0]?.toolkit;
    markCallerTurnOutsider(
      context,
      listed.connectionId === asked
        ? { kind: 'connector', connectionId: asked, tool, ...(toolkit ? { toolkit } : {}) }
        : { kind: 'dorkos-tool', tool }
    );
  }
  return { connectionId: listed.connectionId, operations };
}

/** The operations list as an agent reads it. */
type AgentOperations = z.infer<typeof AgentOperationsResponseSchema>;

const ConnectorRequestStatusInputSchema = z.object({ requestId: z.string().min(1) }).strict();

const requestConnection = defineCapability({
  id: 'connectors.request_connection',
  title: 'Request service access',
  description:
    'Ask the owner for access to one service when the granted connections do not cover the work. ' +
    `serviceSlug is an exact service id; find it with ${SERVICE_CATALOG_TOOL_NAME} instead of ` +
    'guessing. An app listed with a setupNote can still be requested; the note says what the ' +
    'owner fixes first. Ask by level, never by action name: access "read" to look at things ' +
    'there, or "read-write" to also change things there; ask for the lowest level the work ' +
    'needs, and say why in reason. Name events only to hear when something new happens there. ' +
    'Asking again for the same service reuses your open request; once it is answered, asking ' +
    'for a level the answer left out opens a new card for the person. `granted` can mean only ' +
    'part of what you asked for. Always check `notGranted` before you rely on write. notGranted ' +
    'lists what is missing and the note says why, so read both before you say what you can do ' +
    'there. If the person chose a lower level, ' +
    "don't ask again unless the work changed or they tell you to. The owner chooses the account; " +
    'this call never lists accounts or grants access by itself. It waits up to ' +
    `${CONNECTOR_REQUEST_LIVE_HOLD_MS / 60_000} minutes for their answer, except when DorkOS ` +
    'cannot reach the service yet: then it answers at once with the choices to offer the ' +
    'person. An answer that comes later still reaches your chat. How long setup takes is up ' +
    'to the person, so never promise a time or say it is instant. Every result carries a note ' +
    'saying what happens next. A command-line login in a shell does not grant access; only ' +
    'the owner connects services.',
  tier: 'observe',
  area: null,
  areaNote: 'connected accounts have their own grant model',
  input: ConnectorAgentConnectionRequestInputSchema,
  output: ConnectorAgentRequestStatusSchema,
  surfaces: {},
  invoke: async (deps, input, context) => {
    const connectorDeps = requireExecutionDeps(deps);
    const principal = requireRuntimePrincipal(context);
    try {
      const requests = requireRequestService(connectorDeps);
      const { status: request, waitForOwner } = await requests.open(principal, input);
      if (
        !waitForOwner ||
        (request.status !== 'awaiting_owner' && request.status !== 'access_pending')
      ) {
        return request;
      }
      return await requests.waitForResolution(principal, request.requestId, context.signal);
    } catch (error) {
      return requestError(error);
    }
  },
});

const getConnectionRequest = defineCapability({
  id: 'connectors.get_connection_request',
  title: 'Check a service request',
  description:
    'Check one service request created by this exact agent session. It returns the request ' +
    "outcome and a note saying what happens next, without revealing the owner's account inventory.",
  tier: 'observe',
  area: null,
  areaNote: 'connected accounts have their own grant model',
  input: ConnectorRequestStatusInputSchema,
  output: ConnectorAgentRequestStatusSchema,
  surfaces: {},
  invoke: async (deps, input, context) => {
    const connectorDeps = requireExecutionDeps(deps);
    try {
      return await requireRequestService(connectorDeps).getForRuntime(
        requireRuntimePrincipal(context),
        input.requestId
      );
    } catch (error) {
      return requestError(error);
    }
  },
});

/** Internal-only operation execution capabilities, split by immutable classification. */
export const connectorExecutionDomain: CapabilityDomain = {
  name: 'connectors',
  assertDeps: requireExecutionDeps,
  capabilities: [
    listGrantedConnections,
    listGrantedOperations,
    requestConnection,
    getConnectionRequest,
    ...ACCESS_CHANGE_CAPABILITIES,
    executionCapability('connectors.execute_read', 'read'),
    executionCapability('connectors.execute_write', 'write'),
    executionCapability('connectors.execute_destructive', 'destructive'),
    // The shell's checked Linear query (DOR-5645): marks with the verified connection's source.
    defineCapability(
      linearQueryCapabilitySpec({
        markRead: (context, connectionId) =>
          markCallerTurnOutsider(context, {
            kind: 'connector',
            connectionId,
            toolkit: 'linear',
            tool: 'linear-query',
          }),
      })
    ),
  ],
};
