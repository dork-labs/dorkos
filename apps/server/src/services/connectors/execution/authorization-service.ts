/** Live, provider-neutral authorization for one exact connector execution. */
import { z } from 'zod';
import {
  connections,
  connectorOperationRevisions,
  connectorProviderInstances,
  and,
  eq,
  type Db,
} from '@dorkos/db';
import {
  type ConnectorExecutionTarget,
  type ConnectorOperationClassification,
  type ConnectorOperationRevision,
} from '@dorkos/shared/connector-schemas';
import {
  type ConnectorExternalAccountRef,
  type ConnectorProvider,
} from '@dorkos/shared/connector-provider';
import type { ApprovalServiceAction } from '@dorkos/shared/approval-schemas';
import type { CapabilityPreflightResult } from '../../core/capabilities/index.js';
import type { ConnectorRegistry } from '../registry.js';
import {
  createCapabilityAuthorityBinding,
  type CapabilityAuthorityBindingProof,
} from '../principal/capability-authority-binding.js';
import { isServerPrincipal } from '../principal/server-principal.js';
import type {
  ConnectorOwnerAuthority,
  ServerPrincipalProof,
} from '../../core/connections-lease/index.js';
import type { ConnectorRuntimeExecutionCapabilityId } from '../runtime-capability-scope.js';
import {
  registryWayHealth,
  type ConnectionWayHealthPort,
} from '../readiness/connection-readiness.js';
import { describeServiceAction } from './approval-card/service-action.js';
import { grantRefusal } from './grant-refusal.js';
import { managedAgentAccess } from './managed-agent-access.js';
import { preflightResultOf } from './reaches-outside.js';
import { withheldActionRefusal } from './withheld-actions.js';
import {
  PRINCIPAL_REQUIRED,
  assertRowExecutable,
  authorityDigest,
  digestActor,
  liveProviderFor,
  matchingGrants,
  operationOf,
  ownerColumns,
  readExecutionRow,
  refuse,
  refuseNotReady,
  resolveExecutionActor,
  validateConnectorArguments,
  type ConnectorAgentOwnershipPort,
  type ResolvedExecutionActor,
} from './live-checks/execution-row.js';

export type { ConnectorAgentOwnershipPort } from './live-checks/execution-row.js';

const CLASSIFICATION_BY_CAPABILITY = {
  'connectors.execute_read': 'read',
  'connectors.execute_write': 'write',
  'connectors.execute_destructive': 'destructive',
} as const satisfies Record<
  ConnectorRuntimeExecutionCapabilityId,
  ConnectorOperationClassification
>;

/** Input to the live authorization decision. */
export interface PrepareConnectorExecutionInput {
  /** Exact classification capability being invoked. */
  readonly capabilityId: ConnectorRuntimeExecutionCapabilityId;
  /** Public target after its surface schema has parsed it. */
  readonly target: ConnectorExecutionTarget;
  /** Authenticated server principal from the calling boundary. */
  readonly principal: ServerPrincipalProof;
  /** Named agent selected by a program/operator surface; runtime callers cannot supply one. */
  readonly requestedAgentId?: string;
}

/** Private execution material returned only after all live checks pass. */
export interface AuthorizedConnectorExecution {
  /** Authenticated binding consumed by the generic capability tier gate. */
  readonly authorityBinding: CapabilityAuthorityBindingProof;
  /** Exact connection owner. */
  readonly owner: ConnectorOwnerAuthority;
  /** Verified actor category retained by immutable usage evidence. */
  readonly actorKind: 'operator' | 'agent' | 'program' | 'runtime';
  /** Stable actor identifier retained by immutable usage evidence. */
  readonly actorId: string;
  /** Stable agent whose exact grant was checked. */
  readonly agentId: string;
  /** Canonical session whose authority was checked, when present. */
  readonly sessionId?: string;
  /** Exact live provider. */
  readonly provider: ConnectorProvider;
  /** Private provider account binding. */
  readonly externalAccountRef: ConnectorExternalAccountRef;
  /** Immutable operation revision selected by the grant. */
  readonly operation: ConnectorOperationRevision;
  /** Arguments validated against the immutable provider schema. */
  readonly arguments: Record<string, unknown>;
  /** Stable configured provider generation rechecked on every attempt. */
  readonly executionConfigGeneration: number;
  /** Usage payer derived from server-owned provider configuration. */
  readonly payer: 'operator_byo' | 'dorkos_managed';
  /**
   * The app, account, action and arguments in words, for an approval card.
   * Read from the stored connection and action, never from the caller.
   */
  readonly serviceAction: ApprovalServiceAction;
  /** Latest applied hosted grant scope, present only for managed execution. */
  readonly managedGrantScopeVersion?: number;
  /**
   * Which hosted grant scope `managedGrantScopeVersion` names: the agent's own,
   * or the owner-wide every-agent scope (DOR-2439). Managed execution only.
   */
  readonly managedGrantSubject?: 'agent' | 'every_agent';
  /** Private hosted revision identity derived from the granted local immutable revision. */
  readonly managedHostedRevisionId?: string;
  /**
   * The usage row's hash of what ran, when the arguments are not kept as they are: a checked
   * Linear query records `checked-query:sha256:<documentHash>` (DOR-5645), never its text.
   */
  readonly argumentsHash?: string;
  /**
   * A checked read-only Linear query on a managed account (DOR-5645): sent as the hosted
   * checked-query request, proved by the read revision in {@link operation}. Never on an
   * exact-action execution.
   */
  readonly managedCheckedQuery?: ManagedCheckedQueryMaterial;
}

/** What a managed checked query sends: the printed document, its variables and its hash. */
export interface ManagedCheckedQueryMaterial {
  readonly document: string;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly documentHash: string;
}

/**
 * What the broker re-checks every attempt through: the exact-action authorization by default, or
 * the checked Linear query's own (DOR-5645). Each re-check runs the preparer's full live checks.
 */
export interface ConnectorExecutionPreparer {
  /** Recheck every live authority fact and return private dispatch material. */
  prepare(input: PrepareConnectorExecutionInput): Promise<AuthorizedConnectorExecution>;
  /** Re-read every synchronous fact for an execution this preparer minted. */
  recheckPreparedSynchronously(
    input: PrepareConnectorExecutionInput,
    prepared: AuthorizedConnectorExecution
  ): AuthorizedConnectorExecution;
}

/** SQLite-backed live connector authorization. */
export class ConnectorExecutionAuthorizationService implements ConnectorExecutionPreparer {
  private readonly preparedExecutions = new WeakSet<object>();
  private readonly wayHealth: ConnectionWayHealthPort;

  /**
   * Construct the authorization service over canonical stores and live providers.
   *
   * @param wayHealth - The live health of the way behind an account, for
   *   refusals that say why it can't be used. Without it, only the registry is read.
   */
  constructor(
    private readonly db: Db,
    private readonly registry: ConnectorRegistry,
    private readonly agentOwnership: ConnectorAgentOwnershipPort,
    wayHealth?: ConnectionWayHealthPort
  ) {
    this.wayHealth = wayHealth ?? registryWayHealth(registry);
  }

  /** Produce the authenticated preflight result consumed by the registry tier gate. */
  async preflight(input: PrepareConnectorExecutionInput): Promise<CapabilityPreflightResult> {
    return preflightResultOf(await this.prepare(input), this.db);
  }

  /** Resolve the immutable capability id for a program target without accepting a caller override. */
  capabilityIdForTarget(
    principal: ServerPrincipalProof,
    target: ConnectorExecutionTarget
  ): ConnectorRuntimeExecutionCapabilityId {
    this.registry.assertAvailable();
    if (!isServerPrincipal(principal))
      return refuse('CONNECTOR_PRINCIPAL_REQUIRED', PRINCIPAL_REQUIRED);
    const owner = ownerColumns(principal.claims.owner);
    const row = this.db
      .select({
        connectionToolkit: connections.toolkit,
        operationToolkit: connectorOperationRevisions.toolkit,
        classification: connectorOperationRevisions.capabilityClassification,
        ownerKind: connectorProviderInstances.ownerKind,
        ownerId: connectorProviderInstances.ownerId,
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
    if (
      !row ||
      row.ownerKind !== owner.ownerKind ||
      row.ownerId !== owner.ownerId ||
      row.connectionToolkit !== row.operationToolkit
    ) {
      return refuse(
        'CONNECTOR_TARGET_NOT_FOUND',
        'The selected connection or operation was not found.'
      );
    }
    return `connectors.execute_${row.classification}`;
  }

  /** Refuse private discovery and execution while canonical migration is unavailable. */
  assertAvailable(): void {
    this.registry.assertAvailable();
  }

  /** Recheck every live authority fact and return private dispatch material. */
  async prepare(input: PrepareConnectorExecutionInput): Promise<AuthorizedConnectorExecution> {
    this.registry.assertAvailable();
    if (!isServerPrincipal(input.principal)) {
      return refuse('CONNECTOR_PRINCIPAL_REQUIRED', PRINCIPAL_REQUIRED);
    }
    const actor = await resolveExecutionActor(
      this.agentOwnership,
      input.principal,
      input.requestedAgentId
    );
    return this.prepareResolved(input, actor);
  }

  /**
   * Re-read every synchronous connector fact after the final asynchronous principal check.
   *
   * Only an execution minted by this service can supply the actor established by the earlier
   * owner check. The broker calls this without another await before allowing provider dispatch.
   */
  recheckPreparedSynchronously(
    input: PrepareConnectorExecutionInput,
    prepared: AuthorizedConnectorExecution
  ): AuthorizedConnectorExecution {
    this.registry.assertAvailable();
    if (!isServerPrincipal(input.principal) || !this.preparedExecutions.has(prepared)) {
      return refuse('CONNECTOR_PRINCIPAL_REQUIRED', PRINCIPAL_REQUIRED);
    }
    return this.prepareResolved(input, {
      actorKind: prepared.actorKind,
      actorId: prepared.actorId,
      agentId: prepared.agentId,
      ...(prepared.sessionId ? { sessionId: prepared.sessionId } : {}),
    });
  }

  private prepareResolved(
    input: PrepareConnectorExecutionInput,
    actor: ResolvedExecutionActor
  ): AuthorizedConnectorExecution {
    const row = readExecutionRow(this.db, input.target);
    const owner = ownerColumns(input.principal.claims.owner);
    assertRowExecutable(row, input.principal.claims.owner, this.wayHealth);
    const expectedClassification = CLASSIFICATION_BY_CAPABILITY[input.capabilityId];
    if (row.classification !== expectedClassification) {
      return refuse(
        'CONNECTOR_CAPABILITY_MISMATCH',
        'This action is a different kind than this tool runs. Use the tool named for its kind: the read, write or destructive tool.'
      );
    }
    if (row.toolkit !== row.operationToolkit) {
      return refuse(
        'CONNECTOR_REVISION_MISMATCH',
        'The operation does not belong to this connection.'
      );
    }
    // Before the grant check, so an agent is never told to ask for an action nobody can run.
    const withheld = withheldActionRefusal(row.operationSlug);
    if (withheld) return refuse('CONNECTOR_ACTION_WITHHELD', withheld);
    const granted = matchingGrants(this.db, actor.agentId, actor.sessionId, input.target);
    if (granted.denied === 'detached') {
      return refuseNotReady(this.wayHealth, 'CONNECTOR_GRANT_REQUIRED', row, {
        offForThisChat: true,
      });
    }
    const missing = grantRefusal(this.db, actor.agentId, input.target, granted, row);
    if (missing) return refuse('CONNECTOR_GRANT_REQUIRED', missing);
    const provider = liveProviderFor(this.registry, row, this.wayHealth);
    const managedHostedRevisionId =
      row.providerMode === 'managed'
        ? z.string().uuid().safeParse(row.providerRevisionRef)
        : undefined;
    if (managedHostedRevisionId && !managedHostedRevisionId.success) {
      return refuse(
        'CONNECTOR_MANAGED_REVISION_REQUIRED',
        'The person needs to review this action again before you can use it. Ask them to check this account’s access on the Connections page in the DorkOS app.'
      );
    }
    const argumentsValue = validateConnectorArguments(row.inputSchemaJson, input.target.arguments);
    const managedAccess =
      row.providerMode === 'managed'
        ? managedAgentAccess(this.db, row.externalAccountRef, actor.agentId, granted)
        : undefined;
    const managedGrantScopeVersion = managedAccess?.applied?.scopeVersion;
    const managedGrantSubject = managedAccess?.applied?.subject;
    if (managedAccess && managedGrantScopeVersion === undefined) {
      return refuseNotReady(this.wayHealth, 'CONNECTOR_MANAGED_AUTHORITY_PENDING', row, {
        authoritySync: managedAccess.sync,
      });
    }
    const operation = operationOf(row);
    const digest = authorityDigest({
      capabilityId: input.capabilityId,
      owner,
      actor: digestActor(actor),
      connectionId: row.connectionId,
      providerInstanceId: row.providerInstanceId,
      executionConfigGeneration: row.executionConfigGeneration,
      managedGrantScopeVersion,
      managedGrantSubject,
      hostedRevisionId: managedHostedRevisionId?.success ? managedHostedRevisionId.data : undefined,
      operationRevisionId: row.operationRevisionId,
      arguments: argumentsValue,
    });
    const authorityBinding = createCapabilityAuthorityBinding({
      digest,
      ...owner,
      agentId: actor.agentId,
      ...(actor.sessionId ? { sessionId: actor.sessionId } : {}),
      connectionId: row.connectionId,
      operationRevisionId: row.operationRevisionId,
    });
    const authorized = Object.freeze({
      authorityBinding,
      owner: input.principal.claims.owner,
      actorKind: actor.actorKind,
      actorId: actor.actorId,
      agentId: actor.agentId,
      ...(actor.sessionId ? { sessionId: actor.sessionId } : {}),
      provider,
      externalAccountRef:
        row.externalAccountRef as AuthorizedConnectorExecution['externalAccountRef'],
      operation,
      arguments: Object.freeze({ ...argumentsValue }),
      serviceAction: describeServiceAction({
        toolkit: row.toolkit,
        connectionLabel: row.connectionLabel,
        identityHint: row.identityHint,
        operationSlug: row.operationSlug,
        inputSchema: operation.inputSchema,
        arguments: argumentsValue,
      }),
      executionConfigGeneration: row.executionConfigGeneration,
      payer: row.providerMode === 'managed' ? 'dorkos_managed' : 'operator_byo',
      ...(managedGrantScopeVersion === undefined ? {} : { managedGrantScopeVersion }),
      ...(managedGrantSubject === undefined ? {} : { managedGrantSubject }),
      ...(managedHostedRevisionId?.success
        ? { managedHostedRevisionId: managedHostedRevisionId.data }
        : {}),
    });
    this.preparedExecutions.add(authorized);
    return authorized;
  }
}
