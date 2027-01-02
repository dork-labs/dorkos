/**
 * Live authorization for one checked read-only Linear query (DOR-5645, Security's conditions).
 *
 * The query runs on an account the agent already holds **Read** on, with that account's own token,
 * and on nothing else. Every check is the exact-action path's own (`live-checks/execution-row.ts`): the owner,
 * a paused or signed-out account, the live provider, an app turned off for this chat. Then the
 * grant: the agent must hold a Read **level** on this very connection (`approverHolding`, the same
 * rule that lets an agent give Read away), so a hand-picked action, a chat whose own setting decides,
 * or Read on another account never counts.
 *
 * What runs depends on how the account is connected:
 * - with the owner's own key, the newest stored raw query action on this account's provider, which
 *   must still be classed `destructive` (it is in no grant, and a catalog that relabelled it fails
 *   closed), with exactly `{ query_or_mutation, variables }` checked against its frozen schema;
 * - through a DorkOS account, one read action the agent holds on this connection, as the hosted
 *   checked-query request's proof; the hosted service picks the raw action itself.
 *
 * This is the only server file that names the raw action (`linear-query-seam.ts` holds that).
 *
 * @module services/connectors/execution/linear-query/linear-query-authorization
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { connectorOperationRevisions, and, desc, eq, inArray, type Db } from '@dorkos/db';
import type { CheckedLinearQuery } from '@dork-labs/connector-providers/linear-query-check';
import type { CapabilityPreflightResult } from '../../../core/capabilities/index.js';
import type { ServerPrincipalProof } from '../../../core/connections-lease/index.js';
import { createCapabilityAuthorityBinding } from '../../principal/capability-authority-binding.js';
import { isServerPrincipal } from '../../principal/server-principal.js';
import type { ConnectorRegistry } from '../../registry.js';
import {
  registryWayHealth,
  type ConnectionWayHealthPort,
} from '../../readiness/connection-readiness.js';
import { approverHolding } from '../../access/approver-holding.js';
import { describeServiceAction } from '../approval-card/service-action.js';
import { agentGrantScope } from '../agent-grant-scope.js';
import { managedAgentAccess } from '../managed-agent-access.js';
import { preflightResultOf } from '../reaches-outside.js';
import type {
  AuthorizedConnectorExecution,
  ConnectorExecutionPreparer,
  PrepareConnectorExecutionInput,
} from '../authorization-service.js';
import {
  PRINCIPAL_REQUIRED,
  assertRowExecutable,
  authorityDigest,
  digestActor,
  liveProviderFor,
  matchingGrants,
  operationOf,
  ownerColumns,
  readConnectionFacts,
  readExecutionRow,
  refuse,
  refuseNotReady,
  validateConnectorArguments,
  type ConnectionFacts,
  type ExecutionRow,
  type ResolvedExecutionActor,
} from '../live-checks/execution-row.js';
import { OWN_CHECK_KIND } from '../usage-store.js';
import { linearQueryUnavailable } from './linear-query-refusals.js';

/** The capability a checked query's authority binding names. */
export const LINEAR_QUERY_BINDING_ID = 'connectors.execute_linear_query';

/** The raw GraphQL action, never in a grant. Only this file names it. */
const RAW_QUERY_SLUG = 'LINEAR_RUN_QUERY_OR_MUTATION';
/** The only toolkit a checked query runs on. */
const LINEAR_TOOLKIT = 'linear';

/** The brand only {@link LinearQueryAuthorization.preparerFor} puts on a preparer. */
declare const CHECKED_QUERY: unique symbol;

/**
 * A checked query's own preparer (DOR-5645, Security's condition): only this authorization mints
 * one, so the broker's checked-query dispatch is the only way to re-check through anything but the
 * exact-action authorization.
 */
export type CheckedQueryPreparer = ConnectorExecutionPreparer & { readonly [CHECKED_QUERY]: true };

const mintedPreparers = new WeakSet<object>();
/** The minted ones that re-check a query DorkOS asks for itself ({@link LinearQueryCall.ownCheck}). */
const ownCheckPreparers = new WeakSet<object>();

/**
 * Whether a value is a preparer this module minted, in this process.
 *
 * @param value - A candidate preparer.
 */
export function isCheckedQueryPreparer(value: unknown): value is CheckedQueryPreparer {
  return typeof value === 'object' && value !== null && mintedPreparers.has(value);
}

/**
 * Whether a preparer was minted for a query DorkOS asks for itself, so the broker can hold the
 * `dorkos-check` surface to exactly those calls.
 *
 * @param preparer - Any preparer the broker was handed.
 */
export function isOwnCheckPreparer(preparer: object): boolean {
  return ownCheckPreparers.has(preparer);
}

/** What an agent is told when it holds no Read level on the account. */
const READ_REQUIRED =
  'A Linear query needs Read on this account, given to this agent. Ask the person for Read on it.';

/** What an agent is told when this chat's own setting for the account shuts it out. */
const CHAT_SETTING_DENIES =
  'This chat’s access to this account isn’t available to this agent right now. Tell the person; they can check it on the Connections page in the DorkOS app.';

/** The codes that say the caller itself can't read here, whatever state the account is in. */
export const LACKS_READ_CODES: ReadonlySet<string> = new Set([
  'CONNECTOR_GRANT_REQUIRED',
  'CONNECTOR_PRINCIPAL_REQUIRED',
]);

/** A runtime principal: a chat's own agent, in its own turn. */
type RuntimePrincipal = ServerPrincipalProof & {
  claims: Extract<ServerPrincipalProof['claims'], { kind: 'runtime' }>;
};

/** One query's call: its account and its checked document. */
export interface LinearQueryCall {
  /** The account the query runs on. */
  readonly connectionId: string;
  /** The checked query. */
  readonly checked: CheckedLinearQuery;
  /**
   * DorkOS asks this for itself, under the agent's access: its usage row is kept, and is not
   * listed as something the agent did. Never set from anything an agent sent.
   */
  readonly ownCheck?: true;
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Authorization for checked Linear queries, over the same stores the exact-action path reads. */
export class LinearQueryAuthorization {
  private readonly prepared = new WeakMap<object, ResolvedExecutionActor>();
  private readonly wayHealth: ConnectionWayHealthPort;

  /**
   * Construct the query authorization.
   *
   * @param db - The connector database.
   * @param registry - The live providers.
   * @param wayHealth - The live health of the way behind an account; the registry's, by default.
   */
  constructor(
    private readonly db: Db,
    private readonly registry: ConnectorRegistry,
    wayHealth?: ConnectionWayHealthPort
  ) {
    this.wayHealth = wayHealth ?? registryWayHealth(registry);
  }

  /**
   * Check one query call for this principal and return its private dispatch material.
   *
   * @param principal - The calling chat's own runtime principal.
   * @param call - The account and the checked query.
   */
  prepare(principal: ServerPrincipalProof, call: LinearQueryCall): AuthorizedConnectorExecution {
    this.registry.assertAvailable();
    const runtime = runtimePrincipal(principal);
    return this.prepareFor(runtime, call, actorOf(runtime));
  }

  /**
   * Whether {@link prepare} would refuse this caller because it holds no Read level here. Only ever
   * a reason not to ask: an account that is paused, signed out or can't be reached answers `false`,
   * as does any other failure, and {@link prepare} still decides.
   *
   * @param principal - The calling chat's own runtime principal.
   * @param connectionId - The account.
   */
  lacksRead(principal: ServerPrincipalProof, connectionId: string): boolean {
    try {
      this.registry.assertAvailable();
      const runtime = runtimePrincipal(principal);
      this.readable(runtime, connectionId, actorOf(runtime));
      return false;
    } catch (error) {
      const code = (error as { payload?: { code?: unknown } } | null)?.payload?.code;
      return typeof code === 'string' && LACKS_READ_CODES.has(code);
    }
  }

  /**
   * The preflight result the registry's gates read: classed `read` for the turn whatever the raw
   * action's own class, so it reaches nobody and never raises a destructive hold or card. The card
   * it would show names the app and account and carries no query text.
   *
   * @param authorized - What {@link prepare} returned.
   */
  preflightResult(authorized: AuthorizedConnectorExecution): CapabilityPreflightResult {
    const asRead = { ...authorized.operation, capabilityClassification: 'read' as const };
    return preflightResultOf({ ...authorized, operation: asRead });
  }

  /**
   * What the broker re-checks this one call through. Each re-check runs every check again, for the
   * actor the first check found, and only on an execution this authorization minted.
   *
   * @param call - The account and the checked query.
   */
  preparerFor(call: LinearQueryCall): CheckedQueryPreparer {
    const preparer: ConnectorExecutionPreparer = {
      prepare: async (input: PrepareConnectorExecutionInput) => this.prepare(input.principal, call),
      recheckPreparedSynchronously: (input, prepared) => {
        this.registry.assertAvailable();
        const actor = this.prepared.get(prepared);
        if (!actor) return refuse('CONNECTOR_PRINCIPAL_REQUIRED', PRINCIPAL_REQUIRED);
        return this.prepareFor(runtimePrincipal(input.principal), call, actor);
      },
    };
    mintedPreparers.add(preparer);
    if (call.ownCheck) ownCheckPreparers.add(preparer);
    return preparer as CheckedQueryPreparer;
  }

  private prepareFor(
    principal: RuntimePrincipal,
    call: LinearQueryCall,
    actor: ResolvedExecutionActor
  ): AuthorizedConnectorExecution {
    const owner = principal.claims.owner;
    const { facts, readIds } = this.readable(principal, call.connectionId, actor);
    const row =
      facts.providerMode === 'managed'
        ? this.readRevisionRow(facts, readIds)
        : this.rawQueryRow(facts);
    const provider = liveProviderFor(this.registry, row, this.wayHealth);
    const { checked } = call;
    const managed = facts.providerMode === 'managed' ? this.managedScope(row, actor) : undefined;
    // Own key: the provider gets exactly the printed document and its variables. Managed: nothing
    // rides as arguments; the checked query is its own request.
    const argumentsValue = managed
      ? {}
      : validateConnectorArguments(row.inputSchemaJson, {
          query_or_mutation: checked.query,
          variables: checked.variables,
        });
    const columns = ownerColumns(owner);
    const digest = authorityDigest({
      capabilityId: LINEAR_QUERY_BINDING_ID,
      owner: columns,
      actor: digestActor(actor),
      connectionId: row.connectionId,
      providerInstanceId: row.providerInstanceId,
      executionConfigGeneration: row.executionConfigGeneration,
      managedGrantScopeVersion: managed?.scopeVersion,
      managedGrantSubject: managed?.subject,
      hostedRevisionId: managed?.hostedRevisionId,
      operationRevisionId: row.operationRevisionId,
      documentHash: checked.documentHash,
      variablesHash: sha256(JSON.stringify(checked.variables)),
    });
    const authorized: AuthorizedConnectorExecution = Object.freeze({
      authorityBinding: createCapabilityAuthorityBinding({
        digest,
        ...columns,
        agentId: actor.agentId,
        ...(actor.sessionId ? { sessionId: actor.sessionId } : {}),
        connectionId: row.connectionId,
        operationRevisionId: row.operationRevisionId,
      }),
      owner,
      actorKind: actor.actorKind,
      actorId: actor.actorId,
      agentId: actor.agentId,
      ...(actor.sessionId ? { sessionId: actor.sessionId } : {}),
      provider,
      externalAccountRef:
        row.externalAccountRef as AuthorizedConnectorExecution['externalAccountRef'],
      operation: operationOf(row),
      arguments: Object.freeze({ ...argumentsValue }),
      // No arguments on the card: no query text can ever reach one.
      serviceAction: describeServiceAction({
        toolkit: row.toolkit,
        connectionLabel: row.connectionLabel,
        identityHint: row.identityHint,
        operationSlug: row.operationSlug,
        inputSchema: {},
        arguments: {},
      }),
      executionConfigGeneration: row.executionConfigGeneration,
      payer: managed ? 'dorkos_managed' : 'operator_byo',
      // The usage row's kind and hash, never the text (Security, DOR-5645).
      argumentsHash: `${call.ownCheck ? OWN_CHECK_KIND : 'checked-query:'}sha256:${checked.documentHash}`,
      ...(managed
        ? {
            managedGrantScopeVersion: managed.scopeVersion,
            managedGrantSubject: managed.subject,
            managedHostedRevisionId: managed.hostedRevisionId,
            managedCheckedQuery: {
              document: checked.query,
              variables: checked.variables,
              documentHash: checked.documentHash,
            },
          }
        : {}),
    });
    this.prepared.set(authorized, actor);
    return authorized;
  }

  /** The account, once it can run actions, and what the agent may read there. */
  private readable(
    principal: RuntimePrincipal,
    connectionId: string,
    actor: ResolvedExecutionActor
  ): { facts: ConnectionFacts; readIds: readonly string[] } {
    const facts = readConnectionFacts(this.db, connectionId);
    assertRowExecutable(facts, principal.claims.owner, this.wayHealth);
    if (facts.toolkit !== LINEAR_TOOLKIT) throw linearQueryUnavailable();
    return { facts, readIds: this.heldReads(facts, actor) };
  }

  /**
   * The agent's live, unpaid read actions on this account, once it holds a Read level here. A chat
   * that turned the app off is told so; a chat whose own setting decides holds no level.
   */
  private heldReads(facts: ConnectionFacts, actor: ResolvedExecutionActor): readonly string[] {
    const scope = agentGrantScope(this.db, {
      agentId: actor.agentId,
      sessionId: actor.sessionId,
      connectionId: facts.connectionId,
    });
    if (scope.kind === 'denied' && scope.reason === 'detached') {
      return refuseNotReady(this.wayHealth, 'CONNECTOR_GRANT_REQUIRED', facts, {
        offForThisChat: true,
      });
    }
    // This chat's own setting is waiting on a change, or was made for another agent: asking for
    // Read would not help.
    if (scope.kind === 'denied') return refuse('CONNECTOR_GRANT_REQUIRED', CHAT_SETTING_DENIES);
    const holding = this.db.transaction((tx) =>
      approverHolding(
        tx,
        { agentId: actor.agentId, sessionId: actor.sessionId },
        facts.connectionId
      )
    );
    if (holding.level === null || holding.readIds.length === 0) {
      return refuse('CONNECTOR_GRANT_REQUIRED', READ_REQUIRED);
    }
    return holding.readIds;
  }

  /** The newest stored raw query action on this account's provider, still classed destructive. */
  private rawQueryRow(facts: ConnectionFacts): ExecutionRow {
    const raw = this.db
      .select({
        id: connectorOperationRevisions.id,
        classification: connectorOperationRevisions.capabilityClassification,
      })
      .from(connectorOperationRevisions)
      .where(
        and(
          eq(connectorOperationRevisions.providerInstanceId, facts.providerInstanceId),
          eq(connectorOperationRevisions.toolkit, LINEAR_TOOLKIT),
          eq(connectorOperationRevisions.operationSlug, RAW_QUERY_SLUG)
        )
      )
      .orderBy(desc(connectorOperationRevisions.discoveredAt), desc(connectorOperationRevisions.id))
      .get();
    // In no grant on purpose: a catalog that ever classed it otherwise fails closed here.
    if (!raw || raw.classification !== 'destructive') throw linearQueryUnavailable();
    return readExecutionRow(this.db, {
      connectionId: facts.connectionId,
      operationRevisionId: raw.id,
    });
  }

  /** The first held read action with a hosted identity, in id order: the hosted request's proof. */
  private readRevisionRow(facts: ConnectionFacts, readIds: readonly string[]): ExecutionRow {
    const candidates = this.db
      .select({
        id: connectorOperationRevisions.id,
        ref: connectorOperationRevisions.providerRevisionRef,
      })
      .from(connectorOperationRevisions)
      .where(
        and(
          inArray(connectorOperationRevisions.id, [...readIds]),
          eq(connectorOperationRevisions.providerInstanceId, facts.providerInstanceId),
          eq(connectorOperationRevisions.toolkit, LINEAR_TOOLKIT),
          eq(connectorOperationRevisions.capabilityClassification, 'read')
        )
      )
      .all()
      .filter((candidate) => z.string().uuid().safeParse(candidate.ref).success)
      .map((candidate) => candidate.id)
      .sort();
    const proof = candidates[0];
    if (proof === undefined) {
      return refuse(
        'CONNECTOR_MANAGED_REVISION_REQUIRED',
        'The person needs to review this account’s access again before a query can run. Ask them to check it on the Connections page in the DorkOS app.'
      );
    }
    return readExecutionRow(this.db, {
      connectionId: facts.connectionId,
      operationRevisionId: proof,
    });
  }

  /** The hosted grant scope that holds the proof read, or a pending-sync refusal. */
  private managedScope(row: ExecutionRow, actor: ResolvedExecutionActor) {
    const granted = matchingGrants(this.db, actor.agentId, actor.sessionId, row);
    const access = managedAgentAccess(this.db, row.externalAccountRef, actor.agentId, granted);
    if (!access.applied) {
      return refuseNotReady(this.wayHealth, 'CONNECTOR_MANAGED_AUTHORITY_PENDING', row, {
        authoritySync: access.sync,
      });
    }
    return {
      scopeVersion: access.applied.scopeVersion,
      subject: access.applied.subject,
      hostedRevisionId: row.providerRevisionRef,
    };
  }
}

function runtimePrincipal(principal: ServerPrincipalProof): RuntimePrincipal {
  if (!isServerPrincipal(principal) || principal.claims.kind !== 'runtime') {
    return refuse('CONNECTOR_PRINCIPAL_REQUIRED', PRINCIPAL_REQUIRED);
  }
  return principal as RuntimePrincipal;
}

/** The chat's own agent, as the actor a query is checked and recorded for. */
function actorOf({ claims }: RuntimePrincipal): ResolvedExecutionActor {
  return {
    actorKind: 'runtime',
    actorId: claims.bindingId,
    agentId: claims.agentId,
    sessionId: claims.canonicalSessionId,
  };
}
