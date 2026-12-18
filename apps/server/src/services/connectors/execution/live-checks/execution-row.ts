/**
 * The live connector facts every execution check reads, shared by the exact-action authorization
 * (`authorization-service.ts`) and the checked Linear query (`linear-query-authorization.ts`, DOR-5645):
 * the stored connection and action, whether the account can run anything right now, the live
 * provider, who is acting, which grants count, and the argument check. One definition, so the two
 * paths can never disagree about an account being paused, signed out or owned by someone else.
 *
 * @module services/connectors/execution/live-checks/execution-row
 */
import { createHash } from 'node:crypto';
import {
  connectionOperationGrants,
  connections,
  connectorOperationRevisions,
  connectorProviderInstances,
  and,
  eq,
  isNull,
  type Db,
} from '@dorkos/db';
import { stableStringify } from '@dorkos/shared/capabilities';
import { checkConnectorArguments, withoutOptionalNulls } from '@dorkos/shared/connector-arguments';
import {
  ConnectorOperationRevisionSchema,
  type ConnectorOperationClassification,
  type ConnectorOperationRevision,
} from '@dorkos/shared/connector-schemas';
import type { ConnectorProvider } from '@dorkos/shared/connector-provider';
import { CapabilityToolError } from '../../../core/capabilities/mcp-envelope.js';
import type { ConnectorRegistry } from '../../registry.js';
import type {
  ConnectorOwnerAuthority,
  ServerPrincipalProof,
} from '../../../core/connections-lease/index.js';
import {
  deriveConnectionReadiness,
  type ConnectionReadinessFacts,
  type ConnectionWayHealthPort,
} from '../../readiness/connection-readiness.js';
import { agentGrantScope, type AgentGrantDenial } from '../agent-grant-scope.js';

/** One connection joined to its provider instance. */
export interface ConnectionFacts {
  connectionId: string;
  externalAccountRef: string;
  toolkit: string;
  connectionLabel: string;
  identityHint: string | null;
  connectionStatus: 'active' | 'expired' | 'revoked' | 'pending';
  lifecycleState: 'connected' | 'disconnected';
  enabled: boolean;
  pausedBy: 'owner' | 'sign_in' | null;
  reconciliationStatus: 'ready' | 'migration_needs_reconcile';
  providerInstanceId: string;
  providerType: string;
  providerMode: 'managed' | 'byo';
  providerStatus: 'available' | 'unavailable' | 'migration_failed';
  executionConfigDigest: string | null;
  executionConfigGeneration: number;
  ownerKind: 'user' | 'local_install' | null;
  ownerId: string | null;
}

/** One connection joined to its provider instance and one of its stored actions. */
export interface ExecutionRow extends ConnectionFacts {
  operationRevisionId: string;
  operationToolkit: string;
  operationSlug: string;
  toolkitVersion: string;
  schemaHash: string;
  providerRevisionRef: string;
  classification: ConnectorOperationClassification;
  retryPolicy: 'never' | 'provider_idempotency_key';
  inputSchemaJson: string;
  discoveredAt: string;
}

/** Who a call runs as, once the principal is checked. */
export interface ResolvedExecutionActor {
  readonly actorKind: 'operator' | 'agent' | 'program' | 'runtime';
  readonly actorId: string;
  readonly agentId: string;
  readonly sessionId?: string;
}

/** Which live grants allow one agent one action, or why a session override shuts it out. */
export interface MatchingGrants {
  readonly named: boolean;
  readonly everyAgent: boolean;
  readonly denied?: AgentGrantDenial;
}

/**
 * Refuse with a code and a sentence an agent reads.
 *
 * @param code - The refusal's code.
 * @param message - What the agent is told.
 */
export function refuse(code: string, message: string): never {
  throw refusal({ error: message, code });
}

/**
 * A refusal an agent reads, with any extra fields it carries (a query rule's name).
 *
 * @param payload - The refusal: its `code`, its `error` sentence, and any carried fields.
 */
export function refusal(payload: {
  readonly code: string;
  readonly error: string;
  readonly [field: string]: unknown;
}): CapabilityToolError {
  return new CapabilityToolError(payload);
}

/** What a caller is told when it isn't a server principal. */
export const PRINCIPAL_REQUIRED =
  'DorkOS couldn’t tell who is running this action, so it didn’t run.';

/**
 * The owner as the provider-instance columns spell it.
 *
 * @param owner - The principal's owner.
 */
export function ownerColumns(owner: ConnectorOwnerAuthority): {
  ownerKind: 'user' | 'local_install';
  ownerId: string;
} {
  return owner.kind === 'user'
    ? { ownerKind: owner.kind, ownerId: owner.userId }
    : { ownerKind: owner.kind, ownerId: owner.installationId };
}

function isPlainJson(value: unknown): boolean {
  if (value === null || ['string', 'boolean'].includes(typeof value)) return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isPlainJson);
  if (typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Object.values(value as Record<string, unknown>).every(isPlainJson);
}

/**
 * The SHA-256 of a value's stable JSON: what an authority binding is keyed on.
 *
 * @param value - Every fact the binding covers.
 */
export function authorityDigest(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

/**
 * The part of the caller an authority digest covers. A runtime caller's binding id is minted anew
 * for every turn, so it is left out: an approval asked for in one turn must still match the exact
 * same call retried in a later turn of the same chat (DOR-5727). The agent and the chat stay in.
 *
 * @param actor - Who the call runs as.
 */
export function digestActor(actor: ResolvedExecutionActor): Record<string, unknown> {
  if (actor.actorKind !== 'runtime') return { ...actor };
  const { actorId: _perTurnBindingId, ...stable } = actor;
  return stable;
}

/** What an agent reads when an account isn't ready but readiness can't name why. */
const NOT_READY_FALLBACK =
  'This account isn’t ready to use right now. Try again in a few minutes, and tell the person if it keeps happening.';

/**
 * Refuse a call on an account that isn't ready, with the readiness words for the agent: why, and
 * what the person must do (DOR-2500).
 *
 * @param wayHealth - The live health of the way behind the account.
 * @param code - The refusal's code.
 * @param row - The account as stored.
 * @param extra - Facts the caller knows beyond the row (turned off for this chat, a pending sync).
 */
export function refuseNotReady(
  wayHealth: ConnectionWayHealthPort,
  code: string,
  row: ConnectionFacts,
  extra: Partial<ConnectionReadinessFacts> = {}
): never {
  const readiness = deriveConnectionReadiness({
    lifecycle:
      row.lifecycleState === 'disconnected' ? 'disconnected' : row.enabled ? 'connected' : 'paused',
    pausedBy: row.pausedBy,
    authenticationStatus: row.connectionStatus,
    reconciliationStatus: row.reconciliationStatus,
    mode: row.providerMode,
    toolkit: row.toolkit,
    way: wayHealth(row.providerInstanceId, row.toolkit),
    ...extra,
  });
  if (readiness.state === 'ready') return refuse(code, NOT_READY_FALLBACK);
  throw new CapabilityToolError({ error: readiness.copy.agent, code, reason: readiness.reason });
}

/** The columns of {@link ConnectionFacts}. */
const CONNECTION_FACT_COLUMNS = {
  connectionId: connections.id,
  externalAccountRef: connections.externalAccountRef,
  toolkit: connections.toolkit,
  connectionLabel: connections.label,
  identityHint: connections.identityHint,
  connectionStatus: connections.status,
  lifecycleState: connections.lifecycleState,
  enabled: connections.enabled,
  pausedBy: connections.pausedBy,
  reconciliationStatus: connections.grantReconciliationStatus,
  providerInstanceId: connectorProviderInstances.id,
  providerType: connectorProviderInstances.type,
  providerMode: connectorProviderInstances.mode,
  providerStatus: connectorProviderInstances.status,
  executionConfigDigest: connectorProviderInstances.executionConfigDigest,
  executionConfigGeneration: connectorProviderInstances.executionConfigGeneration,
  ownerKind: connectorProviderInstances.ownerKind,
  ownerId: connectorProviderInstances.ownerId,
};

/**
 * Read one connection with one of its provider instance's stored actions.
 *
 * @param db - The connector database.
 * @param target - The connection and the action revision.
 * @throws `CONNECTOR_TARGET_NOT_FOUND` when either is missing or they don't belong together.
 */
export function readExecutionRow(
  db: Db,
  target: { readonly connectionId: string; readonly operationRevisionId: string }
): ExecutionRow {
  const row = db
    .select({
      ...CONNECTION_FACT_COLUMNS,
      operationRevisionId: connectorOperationRevisions.id,
      operationToolkit: connectorOperationRevisions.toolkit,
      operationSlug: connectorOperationRevisions.operationSlug,
      toolkitVersion: connectorOperationRevisions.toolkitVersion,
      schemaHash: connectorOperationRevisions.schemaHash,
      providerRevisionRef: connectorOperationRevisions.providerRevisionRef,
      classification: connectorOperationRevisions.capabilityClassification,
      retryPolicy: connectorOperationRevisions.retryPolicy,
      inputSchemaJson: connectorOperationRevisions.inputSchemaJson,
      discoveredAt: connectorOperationRevisions.discoveredAt,
    })
    .from(connections)
    .innerJoin(
      connectorProviderInstances,
      eq(connectorProviderInstances.id, connections.providerInstanceId)
    )
    .innerJoin(
      connectorOperationRevisions,
      and(
        eq(connectorOperationRevisions.id, target.operationRevisionId),
        eq(connectorOperationRevisions.providerInstanceId, connections.providerInstanceId)
      )
    )
    .where(eq(connections.id, target.connectionId))
    .get();
  if (!row) {
    return refuse(
      'CONNECTOR_TARGET_NOT_FOUND',
      'The selected connection or operation was not found.'
    );
  }
  return row;
}

/**
 * Read one connection with its provider instance, before any action is chosen.
 *
 * @param db - The connector database.
 * @param connectionId - The connection.
 * @throws `CONNECTOR_TARGET_NOT_FOUND` when it is missing.
 */
export function readConnectionFacts(db: Db, connectionId: string): ConnectionFacts {
  const row = db
    .select(CONNECTION_FACT_COLUMNS)
    .from(connections)
    .innerJoin(
      connectorProviderInstances,
      eq(connectorProviderInstances.id, connections.providerInstanceId)
    )
    .where(eq(connections.id, connectionId))
    .get();
  if (!row) {
    return refuse('CONNECTOR_TARGET_NOT_FOUND', 'The selected connection was not found.');
  }
  return row;
}

/**
 * Refuse an account this owner doesn't own, whose sign-in ended, or that can't run anything now.
 *
 * @param row - The account as stored.
 * @param owner - The calling principal's owner.
 * @param wayHealth - The live health of the way behind the account.
 */
export function assertRowExecutable(
  row: ConnectionFacts,
  owner: ConnectorOwnerAuthority,
  wayHealth: ConnectionWayHealthPort
): void {
  const columns = ownerColumns(owner);
  if (
    !row.ownerKind ||
    !row.ownerId ||
    row.ownerKind !== columns.ownerKind ||
    row.ownerId !== columns.ownerId
  ) {
    refuse('CONNECTOR_OWNER_MISMATCH', 'That account isn’t one this agent can use.');
  }
  if (
    row.lifecycleState === 'connected' &&
    row.enabled &&
    (row.connectionStatus === 'expired' || row.connectionStatus === 'revoked')
  ) {
    // The service said this sign-in ended; readiness names the one fix.
    refuseNotReady(wayHealth, 'CONNECTOR_SIGN_IN_ENDED', row);
  }
  if (
    row.lifecycleState !== 'connected' ||
    !row.enabled ||
    row.connectionStatus !== 'active' ||
    row.reconciliationStatus !== 'ready' ||
    row.providerStatus !== 'available' ||
    !row.executionConfigDigest ||
    row.executionConfigGeneration < 1
  ) {
    refuseNotReady(wayHealth, 'CONNECTOR_NOT_EXECUTABLE', row);
  }
}

/**
 * The live provider behind an account, refused unless it is the stored type and can run actions.
 *
 * @param registry - The live providers.
 * @param row - The account as stored.
 * @param wayHealth - The live health of the way behind the account.
 */
export function liveProviderFor(
  registry: ConnectorRegistry,
  row: ConnectionFacts,
  wayHealth: ConnectionWayHealthPort
): ConnectorProvider {
  const provider = registry.resolveProviderInstance(
    ConnectorOperationRevisionSchema.shape.providerInstanceId.parse(row.providerInstanceId)
  );
  if (!provider || provider.type !== row.providerType) {
    return refuseNotReady(wayHealth, 'CONNECTOR_PROVIDER_UNAVAILABLE', row);
  }
  if (provider.getCapabilities().capabilities.execution.status !== 'available') {
    return refuseNotReady(wayHealth, 'CONNECTOR_EXECUTION_UNSUPPORTED', row);
  }
  return provider;
}

/**
 * The stored action as an immutable revision.
 *
 * @param row - The account and action as stored.
 */
export function operationOf(row: ExecutionRow): ConnectorOperationRevision {
  return ConnectorOperationRevisionSchema.parse({
    id: row.operationRevisionId,
    providerInstanceId: row.providerInstanceId,
    toolkit: row.operationToolkit,
    operationSlug: row.operationSlug,
    toolkitVersion: row.toolkitVersion,
    schemaHash: row.schemaHash,
    capabilityClassification: row.classification,
    retryPolicy: row.retryPolicy,
    inputSchema: JSON.parse(row.inputSchemaJson),
    discoveredAt: row.discoveredAt,
  });
}

/**
 * Which live grants allow this agent this exact revision right now. Which grants count (a session
 * override deciding alone, then the agent's own and "Every agent") is `agentGrantScope`, the one
 * definition the agent request service shares. `named` covers the agent's own and its session's
 * grants, `everyAgent` the owner-wide grant.
 *
 * @param db - The connector database.
 * @param agentId - The agent.
 * @param sessionId - The session it acts in, when it has one.
 * @param target - The connection and the exact action revision.
 */
export function matchingGrants(
  db: Db,
  agentId: string,
  sessionId: string | undefined,
  target: { readonly connectionId: string; readonly operationRevisionId: string }
): MatchingGrants {
  const scope = agentGrantScope(db, { agentId, sessionId, connectionId: target.connectionId });
  if (scope.kind === 'denied') return { named: false, everyAgent: false, denied: scope.reason };
  const subjects = db
    .select({ subjectType: connectionOperationGrants.subjectType })
    .from(connectionOperationGrants)
    .where(
      and(
        eq(connectionOperationGrants.connectionId, target.connectionId),
        eq(connectionOperationGrants.operationRevisionId, target.operationRevisionId),
        isNull(connectionOperationGrants.revokedAt),
        scope.subject
      )
    )
    .all()
    .map((row) => row.subjectType);
  return {
    named: subjects.some((subject) => subject !== 'every_agent'),
    everyAgent: subjects.includes('every_agent'),
  };
}

/**
 * The arguments as the agent sent them, once they satisfy the operation's frozen input schema.
 * Only a `null` on an optional field is dropped first (`withoutOptionalNulls`); nothing is filled
 * in or coerced. The digest binds, the audit records and the provider receives this very object,
 * and the provider applies its own defaults (`checkConnectorArguments`).
 *
 * @param inputSchemaJson - The action's stored input schema.
 * @param argumentsValue - The arguments to check.
 */
export function validateConnectorArguments(
  inputSchemaJson: string,
  argumentsValue: Record<string, unknown>
): Record<string, unknown> {
  if (!isPlainJson(argumentsValue)) {
    return refuse('CONNECTOR_ARGUMENTS_INVALID', 'Connector arguments must be plain JSON data.');
  }
  let inputSchema: unknown;
  try {
    inputSchema = JSON.parse(inputSchemaJson);
  } catch {
    // Unreadable: left undefined, and refused as such below.
  }
  const cleaned = withoutOptionalNulls(inputSchema, argumentsValue);
  const check =
    inputSchema !== null && typeof inputSchema === 'object' && !Array.isArray(inputSchema)
      ? checkConnectorArguments(inputSchema as Record<string, unknown>, cleaned)
      : ({ ok: false, reason: 'schema_unreadable' } as const);
  if (check.ok) return cleaned;
  if (check.reason === 'schema_unreadable') {
    return refuse(
      'CONNECTOR_ARGUMENTS_INVALID',
      "This operation's input schema cannot be checked, so it cannot run."
    );
  }
  return refuse(
    'CONNECTOR_ARGUMENTS_INVALID',
    check.problem
      ? `Connector arguments do not match the operation's input schema: ${check.problem}.`
      : "Connector arguments do not match the operation's input schema."
  );
}

/** Verified agent ownership used only by program and operator surfaces. */
export interface ConnectorAgentOwnershipPort {
  /** Return whether an owner may deliberately act through one stable agent. */
  ownsAgent(owner: ConnectorOwnerAuthority, agentId: string): boolean | Promise<boolean>;
}

/**
 * Who a call runs as: a chat's own agent for a runtime principal, the agent itself, or an agent a
 * program or the person named and owns.
 *
 * @param agentOwnership - Whether an owner owns a named agent.
 * @param principal - The authenticated caller.
 * @param requestedAgentId - The agent a program or the person named, if any.
 */
export async function resolveExecutionActor(
  agentOwnership: ConnectorAgentOwnershipPort,
  principal: ServerPrincipalProof,
  requestedAgentId?: string
): Promise<ResolvedExecutionActor> {
  const { claims } = principal;
  if (claims.kind === 'runtime') {
    if (requestedAgentId !== undefined) {
      return refuse(
        'CONNECTOR_AGENT_OVERRIDE_DENIED',
        'This action runs as the agent in this chat. It can’t run as another agent.'
      );
    }
    return {
      actorKind: 'runtime',
      actorId: claims.bindingId,
      agentId: claims.agentId,
      sessionId: claims.canonicalSessionId,
    };
  }
  if (claims.kind === 'agent') {
    if (requestedAgentId !== undefined && requestedAgentId !== claims.agentId) {
      return refuse(
        'CONNECTOR_AGENT_OVERRIDE_DENIED',
        'An agent can’t use another agent’s access.'
      );
    }
    return { actorKind: 'agent', actorId: claims.agentId, agentId: claims.agentId };
  }
  if (claims.kind === 'program' || claims.kind === 'operator') {
    if (!requestedAgentId) {
      return refuse('CONNECTOR_AGENT_REQUIRED', 'Say which of your agents this action runs as.');
    }
    if (!(await agentOwnership.ownsAgent(claims.owner, requestedAgentId))) {
      return refuse('CONNECTOR_AGENT_NOT_OWNED', 'That agent isn’t one of yours.');
    }
    return {
      actorKind: claims.kind,
      actorId: claims.kind === 'program' ? claims.credentialId : ownerColumns(claims.owner).ownerId,
      agentId: requestedAgentId,
    };
  }
  return refuse(
    'CONNECTOR_CALLER_UNSUPPORTED',
    'Only an agent, or a program the person allowed, can run app actions.'
  );
}
